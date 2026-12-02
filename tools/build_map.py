"""Build public/data/sector62.json (Sectors 62 + 63) from:
  tools/raw.osm                      roads, parks, metro, landuse, names   (OpenStreetMap, ODbL)
  tools/overture_buildings.geojson   building footprints: OSM + Google + Microsoft (Overture Maps)
  tools/landmarks.json               hand-tuned real buildings (heights, names, glass style)

Re-download sources:
  curl -A "gta-noida-dev" "https://api.openstreetmap.org/api/0.6/map?bbox=77.352,28.600,77.398,28.640" -o tools/raw.osm
  python -m overturemaps download --bbox=77.352,28.600,77.398,28.640 -f geojson --type=building -o tools/overture_buildings.geojson
Coordinates become metres around (LAT0, LON0): x = east, z = north.
"""
import json, math, random, sys, xml.etree.ElementTree as ET

OUT = 'public/data/sector62.json'
LAT0, LON0 = 28.620, 77.375
KX = math.cos(math.radians(LAT0)) * 111320
KZ = 110540
HALF = 2200

ROAD_W = {'motorway': 14, 'trunk': 14, 'primary': 12, 'secondary': 11, 'tertiary': 9,
          'motorway_link': 7, 'trunk_link': 7, 'primary_link': 7, 'secondary_link': 7, 'tertiary_link': 7,
          'residential': 6.5, 'unclassified': 6.5, 'living_street': 5, 'service': 4.5}
PATH_W = {'footway': 2, 'cycleway': 2, 'path': 1.6, 'steps': 2, 'pedestrian': 4, 'track': 3}
GREEN_LEISURE = {'park', 'garden', 'pitch'}
GREEN_LANDUSE = {'grass', 'recreation_ground', 'forest', 'grassland', 'meadow', 'village_green'}
ZONES = {'commercial': 'c', 'retail': 'c', 'industrial': 'i', 'residential': 'r', 'education': 'e', 'institutional': 'e'}


def proj(lat, lon):
    return [round((lon - LON0) * KX, 1), round((lat - LAT0) * KZ, 1)]


def area(p):
    return abs(sum(p[i][0] * p[i - 1][1] - p[i - 1][0] * p[i][1] for i in range(len(p)))) / 2


def centroid(p):
    return [round(sum(q[0] for q in p) / len(p), 1), round(sum(q[1] for q in p) / len(p), 1)]


def near(p):
    return any(abs(x) < HALF and abs(z) < HALF for x, z in p)


def pip(x, z, p):
    inside, j = False, len(p) - 1
    for i in range(len(p)):
        (xi, zi), (xj, zj) = p[i], p[j]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi:
            inside = not inside
        j = i
    return inside


def guess_height(a, zone, r):
    # ponytail: footprint+zone heuristic; real heights only exist for ~2% of buildings.
    # Add true values to tools/landmarks.json (or Google Open Buildings 2.5D) for accuracy.
    if a < 60: f = r.randint(1, 2)
    elif a < 250: f = r.randint(2, 4)
    elif a < 800: f = r.randint(3, 5)
    elif a < 2500: f = r.randint(4, 8) if zone in 'ce' else r.randint(3, 5)
    else: f = r.randint(8, 14) if zone == 'c' else r.randint(3, 6)
    return f * 3.4


def main():
    root = ET.parse('tools/raw.osm').getroot()
    nodes = {n.get('id'): proj(float(n.get('lat')), float(n.get('lon'))) for n in root.iter('node')}
    ways = {}
    for w in root.iter('way'):
        pts = [nodes[nd.get('ref')] for nd in w.iter('nd') if nd.get('ref') in nodes]
        ways[w.get('id')] = (pts, {t.get('k'): t.get('v') for t in w.iter('tag')})
    for r in root.iter('relation'):  # multipolygons: give outer ways the relation's tags
        rt = {t.get('k'): t.get('v') for t in r.iter('tag')}
        if rt.get('type') == 'multipolygon':
            for m in r.iter('member'):
                if m.get('type') == 'way' and m.get('role') == 'outer' and m.get('ref') in ways:
                    pts, wt = ways[m.get('ref')]
                    ways[m.get('ref')] = (pts, {**rt, **wt})

    out = {'origin': [LAT0, LON0], 'half': HALF, 'buildings': [], 'roads': [], 'paths': [], 'green': [],
           'water': [], 'metro': [], 'stations': [], 'walls': [], 'signals': [], 'places': []}
    zones = []
    for wid, (pts, t) in ways.items():
        if len(pts) < 2 or not near(pts):
            continue
        closed = len(pts) > 3 and pts[0] == pts[-1]
        hw = t.get('highway')
        if hw in ROAD_W:
            p = pts[::-1] if t.get('oneway') == '-1' else pts
            road = {'p': p, 'w': ROAD_W[hw], 'k': hw}
            if t.get('oneway') in ('yes', '-1') or hw in ('motorway', 'motorway_link') or t.get('junction') == 'roundabout':
                road['o'] = 1
            if t.get('name'): road['n'] = t['name']
            out['roads'].append(road)
        elif hw in PATH_W:
            out['paths'].append({'p': pts, 'w': PATH_W[hw]})
        elif t.get('railway') == 'subway' and (t.get('bridge') or t.get('layer', '0') >= '1'):
            out['metro'].append(pts)
        elif t.get('barrier') == 'wall' and not closed:
            out['walls'].append(pts)
        elif closed and (t.get('leisure') in GREEN_LEISURE or t.get('landuse') in GREEN_LANDUSE or t.get('natural') == 'grassland'):
            out['green'].append(pts[:-1])
        elif closed and (t.get('natural') == 'water' or t.get('leisure') == 'swimming_pool' or t.get('landuse') == 'basin'):
            out['water'].append(pts[:-1])
        if closed and t.get('landuse') in ZONES:
            zones.append((ZONES[t['landuse']], pts[:-1]))

    for n in root.iter('node'):
        t = {x.get('k'): x.get('v') for x in n.iter('tag')}
        p = nodes[n.get('id')]
        if not near([p]):
            continue
        if t.get('railway') == 'station' and t.get('name'):
            out['stations'].append({'n': t['name'], 'c': p})
        elif t.get('highway') == 'traffic_signals':
            out['signals'].append(p)
        elif 'name' in t and ('amenity' in t or 'shop' in t):
            out['places'].append({'n': t['name'], 'c': p})

    # ---- buildings from Overture ----
    landmarks = json.load(open('tools/landmarks.json', encoding='utf8'))
    for lm in landmarks:
        lm['xz'] = proj(lm['lat'], lm['lon'])
    feats = json.load(open('tools/overture_buildings.geojson', encoding='utf8'))['features']
    blds = []
    for i, f in enumerate(feats):
        g = f['geometry']
        ring = g['coordinates'][0] if g['type'] == 'Polygon' else g['coordinates'][0][0]
        ring = [proj(lat, lon) for lon, lat in ring]
        if ring[0] == ring[-1]: ring = ring[:-1]
        if len(ring) < 3 or not near(ring):
            continue
        a = area(ring)
        if a < 12:
            continue
        pr = f['properties']
        c = centroid(ring)
        zone = next((z for z, zp in zones if pip(c[0], c[1], zp)), '-')
        r = random.Random(i)
        if pr.get('height'): h = pr['height']
        elif pr.get('num_floors'): h = pr['num_floors'] * 3.4 + 1
        else: h = guess_height(a, zone, r)
        b = {'p': ring, 'h': round(h, 1), 'a': a, 'c': c}
        name = (pr.get('names') or {}).get('primary')
        if name: b['n'] = name
        # office/IT towers get glass facades
        big_office = zone in 'c' and h > 20 or (name and any(k in name.lower() for k in ('tower', 'park', 'thum', 'logix', 'cyber')))
        if big_office or (zone == 'c' and r.random() < .35): b['s'] = 'g'
        blds.append(b)

    for lm in landmarks:  # building containing the point, else nearest centroid within 40 m
        x, z = lm['xz']
        hit = next((b for b in blds if pip(x, z, b['p'])), None)
        if not hit:
            cand = min(blds, key=lambda b: (b['c'][0] - x) ** 2 + (b['c'][1] - z) ** 2)
            if math.dist(cand['c'], (x, z)) < 40: hit = cand
        if not hit:
            print('landmark not matched:', lm['n'], file=sys.stderr); continue
        hit['n'] = lm['n']; hit['lm'] = 1
        # known floors win; otherwise a landmark office is at least ~8 floors
        hit['h'] = lm['floors'] * 3.6 + 2 if 'floors' in lm else max(hit['h'], 30)
        if lm.get('style'): hit['s'] = lm['style'][0]

    for b in blds:
        if 'n' in b: out['places'].append({'n': b['n'], 'c': b['c']})
        del b['a'], b['c']
    out['buildings'] = blds

    with open(OUT, 'w') as f:
        json.dump(out, f, separators=(',', ':'))
    print({k: len(v) for k, v in out.items() if isinstance(v, list)}, file=sys.stderr)


if __name__ == '__main__':
    main()
