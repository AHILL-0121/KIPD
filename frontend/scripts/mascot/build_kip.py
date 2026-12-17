"""Builds the 3D Kip owl and its animation clips, then exports public/mascot/kip.glb.

Run from frontend/:
  blender --background --factory-startup --python scripts/mascot/build_kip.py
  (add `-- --preview <dir>` to also render one PNG per clip for checking)

Blender is Z-up and Kip faces -Y; the glTF export turns that into Y-up, facing +Z.
Expressions (eyes_*) and hats (hat_*) are all in the file; the web component shows one of each.
"""
import math
import os
import sys

import bpy
from mathutils import Euler, Vector

FPS = 30
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, '..', '..', 'public', 'mascot', 'kip.glb'))

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = FPS


# ---------- helpers ----------

def linear(hex_color):
    def channel(i):
        c = int(hex_color[i:i + 2], 16) / 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (channel(0), channel(2), channel(4), 1.0)


def material(name, hex_color, rough=0.65, metal=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.diffuse_color = linear(hex_color)
    bsdf = m.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = linear(hex_color)
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Metallic'].default_value = metal
    return m


ORANGE = material('orange', 'F29422')
ORANGE_DEEP = material('orange_deep', 'D9730F')
CREAM = material('cream', 'FFF1D6')
WHITE = material('white', 'FFFFFF', 0.4)
INK = material('ink', '24150F', 0.2)
BEAK = material('beak', 'FFB61F', 0.45)
FEET = material('feet', 'E8801A', 0.5)
CHEEK = material('cheek', 'FF8A65')
TEAL = material('teal', '0B6B6F', 0.55)
TEAL_DEEP = material('teal_deep', '085052', 0.55)
GOLD = material('gold', 'F5BE3C', 0.3, 0.35)


def link(obj, parent, pos):
    """Parent obj; pos is given in world space at rest."""
    scene.collection.objects.link(obj)
    world = Vector(pos)
    obj.location = world - parent['world'] if parent else world
    if parent:
        obj.parent = parent['obj']
    return {'obj': obj, 'world': world}


def empty(name, pos, parent=None):
    return link(bpy.data.objects.new(name, None), parent, pos)


def mesh(name, verts, faces, mat, pos, parent, rot=(0, 0, 0), subdiv=0):
    data = bpy.data.meshes.new(name)
    data.from_pydata(verts, [], faces)
    data.materials.append(mat)
    for poly in data.polygons:
        poly.use_smooth = True
    obj = bpy.data.objects.new(name, data)
    obj.rotation_euler = rot
    if subdiv:
        mod = obj.modifiers.new('subdiv', 'SUBSURF')
        mod.levels = mod.render_levels = subdiv
    return link(obj, parent, pos)


def ball(name, radii, mat, pos, parent, rot=(0, 0, 0), taper=0.0, segs=24, rings=16):
    """Ellipsoid. taper > 0 narrows the top, < 0 narrows the bottom."""
    verts, faces = [(0, 0, radii[2])], []
    for r in range(1, rings):
        phi = math.pi * r / rings
        z = math.cos(phi)
        k = math.sin(phi) * (1 - taper * z)
        for s in range(segs):
            a = 2 * math.pi * s / segs
            verts.append((radii[0] * k * math.cos(a), radii[1] * k * math.sin(a), radii[2] * z))
    verts.append((0, 0, -radii[2]))
    last = len(verts) - 1
    for s in range(segs):
        n = (s + 1) % segs
        faces.append((0, 1 + s, 1 + n))
        faces.append((last, last - segs + n, last - segs + s))
        for r in range(rings - 2):
            a, b = 1 + r * segs, 1 + (r + 1) * segs
            faces.append((a + s, b + s, b + n, a + n))
    return mesh(name, verts, faces, mat, pos, parent, rot)


def lathe(name, profile, mat, pos, parent, rot=(0, 0, 0), segs=32):
    """Solid of revolution around Z from (radius, height) pairs, capped at both ends."""
    verts, faces = [], []
    for radius, z in profile:
        for s in range(segs):
            a = 2 * math.pi * s / segs
            verts.append((radius * math.cos(a), radius * math.sin(a), z))
    for r in range(len(profile) - 1):
        a, b = r * segs, (r + 1) * segs
        for s in range(segs):
            n = (s + 1) % segs
            faces.append((a + s, a + n, b + n, b + s))
    faces.append(tuple(reversed(range(segs))))
    faces.append(tuple(range((len(profile) - 1) * segs, len(profile) * segs)))
    obj = mesh(name, verts, faces, mat, pos, parent, rot)
    obj['obj'].data.set_sharp_from_angle(angle=math.radians(40))
    return obj


def tube(name, points, radius, mat, parent, segs=10):
    """Rounded stroke through world-space points (closed eyes, brows, mouth)."""
    pts = [Vector(p) for p in points]
    origin = sum(pts, Vector()) / len(pts)
    verts, faces = [], []
    for i, p in enumerate(pts):
        tangent = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
        u = tangent.orthogonal().normalized() if i == 0 else (u - tangent * u.dot(tangent)).normalized()
        v = tangent.cross(u)
        for s in range(segs):
            a = 2 * math.pi * s / segs
            verts.append(p - origin + (u * math.cos(a) + v * math.sin(a)) * radius)
    for i in range(len(pts) - 1):
        for s in range(segs):
            n = (s + 1) % segs
            faces.append((i * segs + s, i * segs + n, (i + 1) * segs + n, (i + 1) * segs + s))
    faces.append(tuple(reversed(range(segs))))
    faces.append(tuple(range((len(pts) - 1) * segs, len(pts) * segs)))
    mesh(name, verts, faces, mat, origin, parent)
    for end, p in (('a', pts[0]), ('b', pts[-1])):
        ball(f'{name}_{end}', (radius,) * 3, mat, p, parent, segs=10, rings=8)


# ---------- the owl ----------

root = empty('kip', (0, 0, 0))
body = empty('body', (0, 0, 0.18), root)
ball('torso', (0.66, 0.54, 0.62), ORANGE, (0, 0, 0.74), body, taper=0.14)
ball('belly', (0.46, 0.2, 0.44), CREAM, (0, -0.39, 0.66), body)
for i, (x, z) in enumerate([(-0.14, 0.74), (0.14, 0.74), (0, 0.6), (-0.14, 0.46), (0.14, 0.46)]):
    y = -0.39 - 0.2 * math.sqrt(max(0, 1 - (x / 0.46) ** 2 - ((z - 0.66) / 0.44) ** 2))
    tube(f'feather{i}', [(x - 0.06, y, z), (x, y - 0.012, z - 0.045), (x + 0.06, y, z)], 0.014, ORANGE, body)

head = empty('head', (0, 0, 1.18), body)
HEAD_C = Vector((0, 0, 1.72))
HEAD_R = (0.94, 0.74, 0.74)
ball('skull', HEAD_R, ORANGE, HEAD_C, head, segs=48, rings=32)


def front(x, z, lift=0.0):
    """Point on the face: the front of the head at (x, z), pushed out by lift."""
    k = 1 - (x / HEAD_R[0]) ** 2 - ((z - HEAD_C.z) / HEAD_R[2]) ** 2
    return (x, -HEAD_R[1] * math.sqrt(max(k, 0)) - lift, z)


for side, s in (('L', -1), ('R', 1)):
    ball(f'tuft_{side}', (0.19, 0.13, 0.36), ORANGE, (s * 0.66, 0.02, 2.28), head,
         rot=(0, s * math.radians(38), 0), taper=0.55)
    ball(f'disc_{side}', (0.42, 0.15, 0.44), CREAM, (s * 0.34, -0.595, 1.76), head, rot=(0, 0, s * 0.3))
    ball(f'cheek_{side}', (0.12, 0.05, 0.075), CHEEK, front(s * 0.64, 1.5, 0.015), head, rot=(0, 0, s * 0.8))

# Open eyes. The web component moves the pupils to follow the pointer and squashes the eye to blink.
eyes_open = empty('eyes_open', (0, -0.78, 1.77), head)
for side, s in (('L', -1), ('R', 1)):
    eye = empty(f'eye_{side}', (s * 0.31, -0.76, 1.77), eyes_open)
    ball(f'sclera_{side}', (0.255, 0.09, 0.285), WHITE, (s * 0.31, -0.74, 1.77), eye)
    pupil = empty(f'pupil_{side}', (s * 0.29, -0.83, 1.76), eye)
    ball(f'iris_{side}', (0.15, 0.055, 0.175), INK, (s * 0.29, -0.825, 1.76), pupil)
    ball(f'glint_{side}', (0.052, 0.025, 0.058), WHITE, (s * 0.29 + 0.055, -0.88, 1.835), pupil)
    ball(f'glint2_{side}', (0.022, 0.012, 0.025), WHITE, (s * 0.29 - 0.045, -0.882, 1.69), pupil)


def arc(name, parent, cx, z, rise, half=0.17):
    pts = [(cx + half * t, -0.775 + 0.03 * t * t, z + rise * (1 - t * t)) for t in [i / 6 - 1 for i in range(13)]]
    tube(name, pts, 0.036, INK, parent)


eyes_happy = empty('eyes_happy', (0, -0.78, 1.77), head)
eyes_closed = empty('eyes_closed', (0, -0.78, 1.77), head)
for side, s in (('L', -1), ('R', 1)):
    arc(f'happy_{side}', eyes_happy, s * 0.31, 1.73, 0.12)
    arc(f'closed_{side}', eyes_closed, s * 0.31, 1.8, -0.1)

brows_sad = empty('brows_sad', (0, -0.76, 2.1), head)
for side, s in (('L', -1), ('R', 1)):
    tube(f'brow_{side}', [front(s * 0.5, 2.05, 0.05), front(s * 0.32, 2.11, 0.1), front(s * 0.15, 2.16, 0.07)],
         0.034, ORANGE_DEEP, brows_sad)

ball('beak_top', (0.15, 0.13, 0.11), BEAK, (0, -0.8, 1.5), head, taper=-0.35)
jaw = empty('jaw', (0, -0.72, 1.45), head)
ball('beak_low', (0.1, 0.09, 0.06), FEET, (0, -0.77, 1.41), jaw)

eyes_dizzy = empty('eyes_dizzy', (0, -0.78, 1.77), head)
for side, s in (('L', -1), ('R', 1)):
    for i, d in enumerate((1, -1)):
        tube(f'x_{side}{i}', [(s * 0.31 - 0.11, -0.79, 1.77 - 0.11 * d), (s * 0.31, -0.8, 1.77),
                              (s * 0.31 + 0.11, -0.79, 1.77 + 0.11 * d)], 0.036, INK, eyes_dizzy)

mouth = empty('mouth_open', (0, -0.76, 1.39), head)
ball('mouth_in', (0.11, 0.07, 0.095), material('mouth', '7A2318'), (0, -0.765, 1.39), mouth)
ball('tongue', (0.065, 0.045, 0.04), CHEEK, (0, -0.815, 1.345), mouth)

# Hats hang from the head so they follow every move.
def cap(name, band, crown_mat):
    group = empty(name, (0, 0, 2.38), head)
    tilt = (math.radians(-6), math.radians(7), 0)
    lathe(f'{name}_crown', [(0.38, 0), (0.43, 0.2), (0.45, 0.3), (0.42, 0.33)], crown_mat, (0, -0.04, 2.36), group, tilt)
    lathe(f'{name}_band', [(0.395, 0), (0.415, 0.09)], band, (0, -0.04, 2.37), group, tilt)
    ball(f'{name}_button', (0.07, 0.07, 0.05), band, (0.04, -0.07, 2.7), group)
    return group


cap('hat_bellhop', GOLD, TEAL)

chef = empty('hat_chef', (0, 0, 2.38), head)
lathe('chef_band', [(0.4, 0), (0.41, 0.24)], WHITE, (0, 0, 2.34), chef)
for i, (x, y, z, r) in enumerate([(-0.27, 0, 2.7, 0.26), (0.27, 0, 2.7, 0.26), (0, -0.08, 2.8, 0.33), (0, 0.18, 2.74, 0.28)]):
    ball(f'chef_puff{i}', (r, r, r * 0.88), WHITE, (x, y, z), chef)

crown = empty('hat_crown', (0, 0, 2.38), head)
lathe('crown_ring', [(0.36, 0), (0.39, 0.17)], GOLD, (0, 0, 2.38), crown)
for i in range(5):
    a = math.radians(-90 + i * 72)
    x, y = 0.36 * math.cos(a), 0.36 * math.sin(a)
    lathe(f'crown_spike{i}', [(0.11, 0), (0.012, 0.25)], GOLD, (x, y, 2.53), crown, segs=16)
    ball(f'crown_gem{i}', (0.045,) * 3, TEAL if i % 2 == 0 else CHEEK, (x, y, 2.79), crown, segs=12, rings=8)

# Bow tie
bow = empty('bowtie', (0, -0.6, 1.07), body)
for side, s in (('L', -1), ('R', 1)):
    ball(f'bow_{side}', (0.17, 0.07, 0.11), TEAL, (s * 0.16, -0.6, 1.07), bow, rot=(0, s * -0.22, 0))
ball('bow_knot', (0.07, 0.075, 0.08), TEAL_DEEP, (0, -0.63, 1.07), bow)

# Wings pivot at the shoulder.
wings = {}
for side, s in (('L', -1), ('R', 1)):
    wing = empty(f'wing_{side}', (s * 0.6, -0.04, 1.08), body)
    ball(f'wingmesh_{side}', (0.15, 0.27, 0.44), ORANGE_DEEP, (s * 0.7, -0.04, 0.73), wing,
         rot=(0, s * math.radians(-15), 0), taper=-0.18)
    for i, dy in enumerate((-0.12, 0.02, 0.15)):
        ball(f'tip_{side}{i}', (0.07, 0.08, 0.15), ORANGE_DEEP, (s * (0.8 - abs(dy) * 0.1), -0.04 + dy, 0.36 + abs(dy) * 0.25),
             wing, rot=(0, s * math.radians(-15), 0))
    wings[side] = wing

for side, s in (('L', -1), ('R', 1)):
    foot = empty(f'foot_{side}', (s * 0.28, -0.12, 0.09), root)
    for i, dx in enumerate((-0.11, 0, 0.11)):
        ball(f'toe_{side}{i}', (0.075, 0.2, 0.085), FEET, (s * 0.28 + dx, -0.28, 0.085), foot, rot=(0, 0, dx * 2.2))


# ---------- animation clips ----------

RIG = ['kip', 'body', 'head', 'jaw', 'wing_L', 'wing_R', 'foot_L', 'foot_R', 'bowtie']
REST = {n: bpy.data.objects[n].location.copy() for n in RIG}


def pose(rx=0, ry=0, rz=0, x=0, y=0, z=0, sx=1, sy=1, sz=1):
    return {'rot': (rx, ry, rz), 'loc': (x, y, z), 'scale': (sx, sy, sz)}


def squash(k):
    """Volume-preserving squash (k<0) and stretch (k>0)."""
    return {'sx': 1 - k * 0.5, 'sy': 1 - k * 0.5, 'sz': 1 + k}


def raised(s, deg, **extra):
    """Lift the wing on side s (-1 left, 1 right) out to the side."""
    return pose(ry=-s * deg, **extra)


def aim(s, target, scale):
    """Point the wing on side s at a world-space target (used to cover the eyes)."""
    shoulder = Vector((s * 0.6, -0.04, 1.08))
    hanging = Vector((s * 0.12, 0, -0.45)).normalized()
    e = hanging.rotation_difference((Vector(target) - shoulder).normalized()).to_euler('XYZ')
    return pose(*(math.degrees(a) for a in e), sx=scale, sy=scale, sz=scale)


def breathe(frames):
    """The exporter leaves out channels that never change, so a held pose would fall back to rest.
    A barely visible in-between key makes every channel of the track move."""
    (t0, a), (t1, b) = frames[0], frames[1]
    mid = {k: [(x + y) / 2 + (0.4 if k == 'rot' else 0.003) for x, y in zip(a[k], b[k])] for k in a}
    return [frames[0], ((t0 + t1) / 2, mid), *frames[1:]]


def clip(name, seconds, tracks):
    """tracks: node -> [(time in 0..1, pose)]. Nodes without a track are keyed at rest."""
    for node in RIG:
        obj = bpy.data.objects[node]
        obj.animation_data_create()
        action = bpy.data.actions.new(f'{name}.{node}')
        obj.animation_data.action = action
        for t, p in breathe(tracks[node]) if node in tracks else [(0, pose()), (1, pose())]:
            frame = 1 + round(t * seconds * FPS)
            obj.location = REST[node] + Vector(p['loc'])
            obj.rotation_euler = [math.radians(a) for a in p['rot']]
            obj.scale = p['scale']
            for path in ('location', 'rotation_euler', 'scale'):
                obj.keyframe_insert(path, frame=frame)
        track = obj.animation_data.nla_tracks.new()
        track.name = name  # tracks with the same name merge into one glTF clip
        track.strips.new(name, 1, action)
        track.mute = True
        obj.animation_data.action = None
        obj.location, obj.rotation_euler, obj.scale = REST[node], (0, 0, 0), (1, 1, 1)


def loop(*frames):
    return [(i / (len(frames) - 1), p) for i, p in enumerate(frames)]


L, R = -1, 1

clip('idle', 3.2, {
    'body': loop(pose(), pose(**squash(0.025)), pose(), pose(**squash(0.025)), pose()),
    'head': loop(pose(), pose(ry=3, z=0.015), pose(), pose(ry=-3, z=0.015), pose()),
    'wing_L': loop(pose(), raised(L, 5), pose(), raised(L, 5), pose()),
    'wing_R': loop(pose(), raised(R, 5), pose(), raised(R, 5), pose()),
})

WAVE_IN, WAVE_OUT = aim(R, (1.05, -0.7, 2.0), 1.4), aim(R, (1.7, -0.5, 1.45), 1.4)
clip('wave', 1.8, {
    'body': loop(pose(), pose(ry=-6), pose(ry=-4), pose(ry=-6), pose(ry=-4), pose()),
    'head': loop(pose(), pose(ry=9), pose(ry=6), pose(ry=9), pose(ry=6), pose()),
    'wing_R': [(0, pose()), (0.18, WAVE_IN), (0.32, WAVE_OUT), (0.46, WAVE_IN),
               (0.6, WAVE_OUT), (0.74, WAVE_IN), (1, pose())],
    'wing_L': loop(pose(), raised(L, 14), pose()),
    'jaw': loop(pose(), pose(z=-0.05), pose(), pose(z=-0.05), pose()),
})

clip('celebrate', 1.4, {
    'kip': [(0, pose()), (0.14, pose()), (0.38, pose(z=0.55)), (0.56, pose(z=0.55, rz=0)),
            (0.74, pose()), (1, pose())],
    'body': [(0, pose()), (0.14, pose(**squash(-0.17))), (0.3, pose(**squash(0.13))), (0.56, pose()),
             (0.76, pose(**squash(-0.15))), (0.9, pose(**squash(0.04))), (1, pose())],
    'head': [(0, pose()), (0.14, pose(rx=10)), (0.4, pose(rx=-12)), (0.76, pose(rx=8)), (1, pose())],
    'wing_L': [(0, pose()), (0.14, raised(L, -8)), (0.34, raised(L, 150)), (0.47, raised(L, 105)),
               (0.6, raised(L, 150)), (0.8, raised(L, 20)), (1, pose())],
    'wing_R': [(0, pose()), (0.14, raised(R, -8)), (0.34, raised(R, 150)), (0.47, raised(R, 105)),
               (0.6, raised(R, 150)), (0.8, raised(R, 20)), (1, pose())],
    'foot_L': [(0, pose()), (0.38, pose(rx=22, z=0.05)), (0.74, pose()), (1, pose())],
    'foot_R': [(0, pose()), (0.38, pose(rx=22, z=0.05)), (0.74, pose()), (1, pose())],
    'jaw': [(0, pose()), (0.25, pose(z=-0.07)), (0.7, pose(z=-0.07)), (1, pose())],
})

SLUMP = pose(rx=7, **squash(-0.05))
clip('sad', 3.0, {
    'body': loop(SLUMP, pose(rx=9, **squash(-0.07)), SLUMP),
    'head': loop(pose(rx=14, z=-0.05), pose(rx=17, z=-0.07, ry=4), pose(rx=14, z=-0.05)),
    'wing_L': loop(raised(L, -6), raised(L, -2), raised(L, -6)),
    'wing_R': loop(raised(R, -6), raised(R, -2), raised(R, -6)),
    'bowtie': loop(pose(ry=9, z=-0.02), pose(ry=9, z=-0.02)),
})

CHIN = aim(R, (0.22, -0.9, 1.34), 1.12)
clip('think', 3.6, {
    'body': loop(pose(), pose(ry=3), pose(), pose(ry=-3), pose()),
    'head': loop(pose(ry=11, rx=-5), pose(ry=14, rx=-7), pose(ry=11, rx=-5), pose(ry=-9, rx=-4), pose(ry=11, rx=-5)),
    'wing_R': loop(CHIN, CHIN),
    'foot_R': loop(pose(), pose(rx=-14), pose(), pose(rx=-14), pose(), pose(), pose()),
})

clip('sleep', 4.0, {
    'body': loop(pose(**squash(-0.04)), pose(**squash(0.05)), pose(**squash(-0.04))),
    'head': loop(pose(rx=9, ry=14, z=-0.05), pose(rx=12, ry=16, z=-0.07), pose(rx=9, ry=14, z=-0.05)),
})

HIDE_L, HIDE_R = aim(L, (-0.3, -1.02, 1.74), 1.38), aim(R, (0.3, -1.02, 1.74), 1.38)
clip('cover', 2.4, {
    'body': loop(pose(**squash(-0.03)), pose(**squash(-0.01)), pose(**squash(-0.03))),
    'head': loop(pose(rx=4), pose(rx=6, ry=3), pose(rx=4)),
    'wing_L': loop(HIDE_L, HIDE_L),
    'wing_R': loop(HIDE_R, HIDE_R),
})

clip('hop', 0.9, {
    'kip': [(0, pose()), (0.2, pose()), (0.5, pose(z=0.28)), (0.78, pose()), (1, pose())],
    'body': [(0, pose()), (0.2, pose(**squash(-0.14))), (0.42, pose(**squash(0.09))),
             (0.8, pose(**squash(-0.11))), (1, pose())],
    'wing_L': [(0, pose()), (0.45, raised(L, 55)), (0.8, raised(L, 8)), (1, pose())],
    'wing_R': [(0, pose()), (0.45, raised(R, 55)), (0.8, raised(R, 8)), (1, pose())],
})


PRESENT = aim(R, (1.25, -0.85, 1.2), 1.15)
PEER = aim(R, (0.4, -1.1, 1.5), 1.35)

clip('walk', 4.8, {
    'kip': [(0, pose()), (0.08, pose(rz=40)), (0.28, pose(x=0.5, rz=40)), (0.36, pose(x=0.5)),
            (0.46, pose(x=0.5, rz=-40)), (0.78, pose(x=-0.5, rz=-40)), (0.86, pose(x=-0.5)),
            (0.9, pose(x=-0.5, rz=40)), (1, pose())],
    'body': loop(*[pose(ry=7 if i % 2 else -7, z=0.07 if i % 2 else 0) for i in range(16)], pose(ry=-7)),
    'foot_L': loop(*[pose(z=0.14, rx=-25) if i % 4 == 1 else pose() for i in range(17)]),
    'foot_R': loop(*[pose(z=0.14, rx=-25) if i % 4 == 3 else pose() for i in range(17)]),
    'wing_L': loop(*[raised(L, 30 if i % 2 else 8) for i in range(16)], raised(L, 8)),
    'wing_R': loop(*[raised(R, 8 if i % 2 else 30) for i in range(16)], raised(R, 8)),
})

SHADE = aim(R, (0.45, -0.95, 2.15), 1.4)
clip('look', 3.2, {
    'kip': [(0, pose()), (0.2, pose(rz=-38)), (0.45, pose(rz=-38)), (0.65, pose(rz=38)), (0.9, pose(rz=38)), (1, pose())],
    'body': loop(pose(), pose(rx=9), pose(), pose(rx=9), pose()),
    'head': [(0, pose()), (0.2, pose(rx=6, ry=-8)), (0.45, pose(rx=-4, ry=-8)), (0.65, pose(rx=6, ry=8)), (1, pose())],
    'wing_R': [(0, pose()), (0.14, SHADE), (0.9, SHADE), (1, pose())],
})

clip('peer', 3.0, {
    'kip': loop(pose(rz=-18), pose(rz=22), pose(rz=-18)),
    'body': loop(pose(rx=8), pose(rx=14, **squash(-0.05)), pose(rx=8)),
    'head': loop(pose(ry=-6), pose(ry=8, rx=6), pose(ry=-6)),
    'wing_R': loop(PEER, PEER),
})

clip('shrug', 1.8, {
    'body': [(0, pose()), (0.25, pose(**squash(0.07))), (0.7, pose(**squash(0.07))), (1, pose())],
    'head': [(0, pose()), (0.25, pose(ry=18, z=-0.05)), (0.7, pose(ry=18, z=-0.05)), (1, pose())],
    'wing_L': [(0, pose()), (0.25, raised(L, 78, rx=-25)), (0.7, raised(L, 78, rx=-25)), (1, pose())],
    'wing_R': [(0, pose()), (0.25, raised(R, 78, rx=-25)), (0.7, raised(R, 78, rx=-25)), (1, pose())],
})

WIPE_L, WIPE_R = aim(L, (-0.45, -1.0, 1.65), 1.3), aim(R, (0.45, -1.0, 1.65), 1.3)
IN_L, IN_R = aim(L, (-0.2, -1.0, 1.55), 1.3), aim(R, (0.2, -1.0, 1.55), 1.3)
clip('cry', 1.6, {
    'body': loop(*[pose(rx=8, **squash(-0.1 if i % 2 else -0.02)) for i in range(8)], pose(rx=8, **squash(-0.02))),
    'head': loop(pose(rx=14, ry=-6), pose(rx=10, ry=6), pose(rx=14, ry=-6)),
    'wing_L': loop(WIPE_L, IN_L, WIPE_L, IN_L, WIPE_L),
    'wing_R': loop(WIPE_R, IN_R, WIPE_R, IN_R, WIPE_R),
})

clip('startle', 1.0, {
    'kip': [(0, pose()), (0.2, pose(z=0.4)), (0.45, pose()), (1, pose())],
    'body': [(0, pose()), (0.2, pose(rx=-10, **squash(0.2))), (0.5, pose(**squash(-0.14))), (0.72, pose(**squash(0.05))), (1, pose())],
    'head': [(0, pose()), (0.2, pose(rx=-14, z=0.1)), (0.6, pose(rx=-6)), (1, pose())],
    'wing_L': [(0, pose()), (0.2, raised(L, 100)), (0.6, raised(L, 45)), (1, pose())],
    'wing_R': [(0, pose()), (0.2, raised(R, 100)), (0.6, raised(R, 45)), (1, pose())],
})

clip('dance', 2.0, {
    'kip': loop(pose(x=-0.22), pose(z=0.2), pose(x=0.22), pose(z=0.2), pose(x=-0.22), pose(z=0.2, rz=180),
                pose(x=0.22, rz=360), pose(z=0.2, rz=360), pose(x=-0.22, rz=360)),
    'body': loop(*[pose(ry=-14 if i % 4 == 0 else 14, **squash(-0.08)) if i % 2 == 0 else pose(**squash(0.08)) for i in range(9)]),
    'head': loop(pose(ry=-14), pose(), pose(ry=14), pose(), pose(ry=-14), pose(), pose(ry=14), pose(), pose(ry=-14)),
    'wing_L': loop(*[raised(L, 140 if i % 4 == 0 else 25) for i in range(9)]),
    'wing_R': loop(*[raised(R, 140 if i % 4 == 2 else 25) for i in range(9)]),
    'foot_L': loop(*[pose(z=0.12) if i % 4 == 2 else pose() for i in range(9)]),
    'foot_R': loop(*[pose(z=0.12) if i % 4 == 0 else pose() for i in range(9)]),
})

SHY = aim(L, (-0.15, -1.1, 1.3), 1.2)
clip('giggle', 1.1, {
    'body': loop(*[pose(ry=6 if i % 2 else -6, **squash(-0.08 if i % 2 else 0.04)) for i in range(8)], pose()),
    'head': loop(pose(), pose(ry=-12, rx=-6), pose(ry=-8), pose(ry=-12, rx=-6), pose()),
    'wing_L': [(0, pose()), (0.2, SHY), (0.8, SHY), (1, pose())],
})

SWEEP = aim(R, (0.1, -1.2, 0.8), 1.2)
clip('bow', 2.0, {
    'body': [(0, pose()), (0.3, pose(rx=32)), (0.65, pose(rx=32)), (1, pose())],
    'head': [(0, pose()), (0.3, pose(rx=12)), (0.65, pose(rx=12)), (1, pose())],
    'wing_L': [(0, pose()), (0.3, raised(L, 65)), (0.65, raised(L, 65)), (1, pose())],
    'wing_R': [(0, pose()), (0.3, SWEEP), (0.65, SWEEP), (1, pose())],
})

HIGH, HIT = aim(R, (1.2, -0.7, 1.9), 1.15), aim(R, (1.0, -1.0, 0.75), 1.15)
clip('work', 1.2, {
    'body': [(0, pose(rx=4)), (0.35, pose(rx=-5)), (0.55, pose(rx=14, **squash(-0.08))), (1, pose(rx=4))],
    'head': loop(pose(rx=8, ry=-6), pose(rx=14, ry=-6), pose(rx=8, ry=-6)),
    'wing_R': [(0, PRESENT), (0.35, HIGH), (0.55, HIT), (0.7, HIT), (1, PRESENT)],
})

LIFT = aim(R, (1.25, -0.85, 1.32), 1.15)
clip('present', 2.4, {
    'body': loop(pose(ry=-3), pose(ry=3, **squash(0.04)), pose(ry=-3)),
    'head': loop(pose(ry=8), pose(ry=11, z=0.03), pose(ry=8)),
    'wing_R': loop(PRESENT, LIFT, PRESENT),
    'wing_L': loop(raised(L, 10), raised(L, 30), raised(L, 10)),
})

clip('dizzy', 1.6, {
    'body': loop(pose(rx=10), pose(ry=12), pose(rx=-10), pose(ry=-12), pose(rx=10)),
    'head': loop(pose(ry=18), pose(rx=-14), pose(ry=-18), pose(rx=14), pose(ry=18)),
    'wing_L': loop(raised(L, 40), raised(L, 70), raised(L, 40), raised(L, 15), raised(L, 40)),
    'wing_R': loop(raised(R, 40), raised(R, 15), raised(R, 40), raised(R, 70), raised(R, 40)),
})

MUFFLE = aim(R, (0.25, -1.05, 1.35), 1.2)
clip('yawn', 2.6, {
    'body': [(0, pose()), (0.4, pose(rx=-6, **squash(0.11))), (0.65, pose(rx=-6, **squash(0.11))), (1, pose(**squash(-0.04)))],
    'head': [(0, pose()), (0.4, pose(rx=-18, ry=8)), (0.65, pose(rx=-18, ry=8)), (1, pose(rx=9, ry=14, z=-0.05))],
    'wing_L': [(0, pose()), (0.4, raised(L, 125)), (0.65, raised(L, 135)), (1, pose())],
    'wing_R': [(0, pose()), (0.4, MUFFLE), (0.65, MUFFLE), (1, pose())],
})


# ---------- props held in the right wing ----------
# Built upright at the wing tip, then counter-rotated so they stay upright in the pose that shows them.

TIP = Vector((0.82, -0.1, 0.36))
STEEL = material('steel', 'AEB8C4', 0.3, 0.6)


def prop(name, held, build):
    group = empty(name, TIP, wings['R'])
    build(group, lambda x, y, z: tuple(TIP + Vector((x, y, z))))
    turn = Euler([math.radians(a) for a in held['rot']], 'XYZ')
    group['obj'].rotation_euler = turn.to_quaternion().inverted().to_euler('XYZ')


def circle(at, radius, z, degrees):
    return [at(radius * math.cos(math.radians(a)), -0.1, z + radius * math.sin(math.radians(a))) for a in degrees]


def magnifier(g, at):
    tube('lens_ring', circle(at, 0.2, 0.33, range(0, 361, 15)), 0.04, TEAL, g)
    tube('lens_handle', [at(0, -0.1, -0.08), at(0, -0.1, 0.13)], 0.055, GOLD, g)


def wrench(g, at):
    tube('wrench_bar', [at(0, -0.1, -0.1), at(0, -0.1, 0.36)], 0.055, STEEL, g)
    tube('wrench_head', circle(at, 0.14, 0.48, range(125, 416, 29)), 0.055, STEEL, g)


def cloche(g, at):
    lathe('tray', [(0.33, 0), (0.35, 0.05)], STEEL, at(0.02, 0, 0.05), g)
    lathe('dome', [(0.32, 0), (0.3, 0.13), (0.23, 0.23), (0.12, 0.29), (0.02, 0.31)], GOLD, at(0.02, 0, 0.1), g)
    ball('dome_knob', (0.055,) * 3, TEAL, at(0.02, 0, 0.45), g)


def key(g, at):
    tube('key_bow', circle(at, 0.15, 0.42, range(0, 361, 18)), 0.05, GOLD, g)
    tube('key_shaft', [at(0, -0.1, -0.12), at(0, -0.1, 0.27)], 0.05, GOLD, g)
    for i, z in enumerate((-0.1, 0.03)):
        tube(f'key_tooth{i}', [at(0, -0.1, z), at(0.14, -0.1, z)], 0.04, GOLD, g)


prop('prop_magnifier', PEER, magnifier)
prop('prop_wrench', PRESENT, wrench)
prop('prop_cloche', PRESENT, cloche)
prop('prop_key', PRESENT, key)


# ---------- export ----------

os.makedirs(os.path.dirname(OUT), exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=OUT, export_format='GLB', export_apply=True, export_yup=True,
    export_animations=True, export_animation_mode='NLA_TRACKS', export_force_sampling=True,
    export_texcoords=False, export_cameras=False, export_lights=False,
)
print(f'KIP exported {OUT} ({os.path.getsize(OUT) // 1024} KB)')


# ---------- optional preview renders ----------

if '--preview' in sys.argv:
    out_dir = sys.argv[sys.argv.index('--preview') + 1]
    cam = bpy.data.cameras.new('cam')
    cam.type, cam.ortho_scale = 'ORTHO', 3.9
    cam_obj = bpy.data.objects.new('cam', cam)
    cam_obj.location, cam_obj.rotation_euler = (0, -10, 1.6), (math.radians(90), 0, 0)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.light = 'STUDIO'
    scene.display.shading.color_type = 'MATERIAL'
    scene.render.film_transparent = True
    scene.render.resolution_x = scene.render.resolution_y = 400
    looks = {'idle': (0, 'open'), 'wave': (0.46, 'open'), 'celebrate': (0.45, 'happy'), 'sad': (0, 'open'),
             'think': (0, 'open'), 'sleep': (0, 'closed'), 'cover': (0, 'closed')}
    lengths = {t.name: t.strips[0].action.frame_range[1] for t in bpy.data.objects['body'].animation_data.nla_tracks}
    for name, (at, eyes) in looks.items():
        for node in RIG:
            for t in bpy.data.objects[node].animation_data.nla_tracks:
                t.mute = t.name != name
        shown = {f'eyes_{eyes}', 'hat_bellhop'} | ({'brows_sad'} if name == 'sad' else set())
        for o in scene.collection.objects:
            if o.name.startswith(('eyes_', 'hat_', 'brows_')) and o.type == 'EMPTY':
                for child in o.children_recursive:
                    child.hide_render = o.name not in shown
        scene.frame_set(1 + round(at * (lengths[name] - 1)))
        scene.render.filepath = os.path.join(out_dir, f'{name}.png')
        bpy.ops.render.render(write_still=True)
