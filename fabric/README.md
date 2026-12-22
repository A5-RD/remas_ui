# Dress motion for Simulate live

`ava-symbolic-piano-c675761bb592-pedal.bin` is Ava's dress for the piano piece
with her right foot on the sustain pedal (`ava-symbolic-piano-c675761bb592.bin`
is the earlier piece without it),
simulated by Blender's cloth solver with the fabric authored in
`ava_belted_cloth_hair_texture.blend`. `sigma-fabric.js` replays it.

If it is shorter than the piece, the player sways back and forth through it.

It belongs to one performance, one starting pose and one dress. When any of them
changes in REMAS, make it again (about 30 minutes) from the REMAS folder:

    blender --background --factory-startup AVA.blend --python-exit-code 1 \
        --python src/visualization/bake_live_dress.py -- PIANO.blend dress.npz
    python src/visualization/pack_live_dress.py dress.npz AVA.glb \
        ../remas_ui/fabric/ava-symbolic-piano-c675761bb592-pedal.bin

The second step needs numpy and scipy. If the GLB holds a different dress, it
says so and stops.
