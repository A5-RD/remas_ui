# Dress motion for Simulate live

`ava-piano-f8e0cc8e7a53.bin` is Ava's dress for the piece Simulate live plays
(experience session `f8e0cc8e7a53`), simulated by Blender's cloth solver with
the fabric authored in `ava_belted_cloth_hair_texture.blend`. `sigma-fabric.js`
replays it. `ava-piano-a9d5d52f2be5.bin` is the piece before it. The
`ava-symbolic-piano-c675761bb592` files are the earliest piece,
with and without her right foot on the sustain pedal.

If it is shorter than the piece, the player sways back and forth through it.

It belongs to one performance, one starting pose and one dress. When any of them
changes in REMAS, make it again (about 30 minutes) from the REMAS folder:

    blender --background --factory-startup AVA.blend --python-exit-code 1 \
        --python src/visualization/bake_live_dress.py -- PIANO.blend dress.npz
    python src/visualization/pack_live_dress.py dress.npz AVA.glb \
        ../remas_ui/fabric/ava-piano-f8e0cc8e7a53.bin

The second step needs numpy and scipy. If the GLB holds a different dress, it
says so and stops.

The file records which motion it was simulated with. REMAS's
`tests/test_performance_chain.py` fails when that motion has changed since, and
`OBJECT_REQUIREMENTS.md` there lists everything that has to change together.
