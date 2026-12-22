# Piano sound for Simulate live

`ava-symbolic-piano-c675761bb592.mp3` is the recorded sound of the offline
symbolic piano session `c675761bb592` (2026-11-17). Its notes are in the REMAS
repository, `src/visualization/piano_performance.py`; change both together.

`ava-symbolic-piano-c675761bb592-pedal.mp3` is the same piece with the sustain
pedal held with each change of harmony, as Ava's right foot presses it. Make it
again from the REMAS folder with

    python src/visualization/render_performance_sound.py \
        ../remas_ui/audio/ava-symbolic-piano-c675761bb592-pedal.mp3

It needs FluidSynth and lame.

The piano sound is the YDP Grand Piano SoundFont (FreePats project,
roberto@zenvoid.org), built from the Zenph Studios Yamaha Disklavier Pro
multisamples for OLPC, licensed
[CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).
