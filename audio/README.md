# Piano sound for Simulate live

`ava-piano-a9d5d52f2be5.mp3` is the sound of the piece Simulate live plays: the
first three minutes of experience session `a9d5d52f2be5` (2026-12-22), which Ava
improvised with her scales, arpeggios and runs, with the sustain pedal held with
each change of harmony as her right foot presses it. Its notes are in the REMAS
repository, `src/visualization/piano_performance_notes.txt`; change both together.
Make it again from the REMAS folder with

    python src/visualization/render_performance_sound.py \
        ../remas_ui/audio/ava-piano-a9d5d52f2be5.mp3

It needs FluidSynth and lame. The two `ava-symbolic-piano-c675761bb592` files are
the earlier piece (offline session `c675761bb592`, 2026-11-17), with and without
the pedal.

The piano sound is the YDP Grand Piano SoundFont (FreePats project,
roberto@zenvoid.org), built from the Zenph Studios Yamaha Disklavier Pro
multisamples for OLPC, licensed
[CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).
