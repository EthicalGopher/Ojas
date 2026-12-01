"""Generate the Play-screen film's clips with Google Flow (Veo 3.1 Lite, 16:9, ~8 s each).

    python3 make_clips.py [shot ...]      # all missing shots, or only the named ones

Runs one clip at a time (one Flow profile), skips clips already in clips/, refuses any clip quoted
over 15 credits. Refs live in refs/final/.
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REF = os.path.join(HERE, 'refs', 'final')

STYLE = (
    'Stylized painterly 3D animated film, not photorealistic: the characters look exactly like the painted 3D '
    'characters in the reference images, hand-painted textures with visible brush strokes, hard warm amber key '
    'light from the side, deep violet-blue shadows, a warm red-orange glow where skin turns into shadow, crisp '
    'painted highlights, bloom, volumetric haze, out-of-focus lights, high contrast. Smooth natural motion, '
    'shallow depth of field, natural human hands with five fingers. No text, no logos except the sun-ring on the '
    'masked hero\'s top, no numbers, no subtitles, no on-screen UI, no music, no dialogue; only natural sounds.'
)
MEERA = ('the sprinter woman from the reference images: long wavy black hair, slim athletic build, black '
         'sleeveless athletic bodysuit with pink piping, black leggings with pink bands at the knees, short black '
         'fingerless gloves, white sneakers')
ARJUN = ('the man from the reference images: short swept brown hair, lean mountaineer build, dark charcoal quilted '
         'padded jacket zipped up, matching dark quilted trousers, dark fingerless gloves, brown hiking boots')
HERO = ('the masked hero from the reference images: a stocky muscular athlete whose whole body and head are smooth '
        'golden-yellow. His head is completely covered by a smooth, seamless golden-yellow full-face mask like a '
        'helmet: no mouth, no lips, no nose, no human skin and no hair visible anywhere on his head, only a thin '
        'dark visor slit across the eyes; he never wears goggles and his face never shows. A dark navy sleeveless '
        'tank top with gold piping and a gold sun-ring logo on the chest, dark navy shorts with gold piping, white '
        'wristbands, white running shoes')
VEERA = ('the woman with the iron arm from the reference images: tan skin, black undercut with a lime-green streak, '
         'slate-grey tank top under a brown leather harness, olive cargo trousers with iron knee pads, combat boots, '
         'her RIGHT hand wrapped in off-white bandages, her LEFT arm a heavy rusted iron prosthetic with glowing teal '
         'vials (teal light only from that left arm)')

SHOTS = {
    # ---- Meera: the stadium at night
    'm1_tunnel': (['meera_front.png', 'group.png'],
        f'At night, {MEERA} walks out of a dark stadium tunnel toward the camera onto a red running track under '
        'hazy floodlights, rolling her shoulders, eyes fixed ahead, pink rim light on her silhouette. Slow dolly back '
        'in front of her.'),
    'm3_sprint_side': (['meera_front.png', 'group.png'],
        f'At night on a red stadium running track, {MEERA} sprints at full speed past the stands, hair streaming '
        'behind her, arms pumping, floodlights flaring behind her. Fast side-on tracking shot moving with her at her '
        'speed, then the camera lets her pull ahead.'),
    'm4_finish': (['meera_front.png', 'group.png'],
        f'At night, {MEERA} bursts across the white finish line of a red running track, slows to a stop, rests her '
        'hands on her knees breathing hard, then straightens up and looks into the camera with a confident half smile. '
        'Low front shot, floodlight haze behind her.'),
    # ---- Arjun: the mountain at dawn
    'a1_ridge': (['arjun_front.png', 'group.png'],
        f'At dawn on a high snowy mountain ridge, {ARJUN} hikes up the ridge toward the camera into a strong wind, '
        'snow blowing across his path, breath fogging, a pink and amber sunrise behind distant peaks. Wide shot, slow '
        'push in.'),
    'a2_climb': (['arjun_front.png', 'group.png'],
        f'On a steep sunlit rock face high above the clouds at sunrise, {ARJUN} climbs hand over hand, reaches up for '
        'a hold, finds it and pulls himself up with a hard breath, chalk dust drifting from his fingers. Camera rises '
        'beside him.'),
    'a3_summit': (['arjun_front.png', 'group.png'],
        f'{ARJUN} hauls himself onto a rocky mountain summit at sunrise, stands up, breathes, looks out over a sea of '
        'clouds glowing amber and pink, then turns his head toward the camera, determined. The camera orbits slowly '
        'around him.'),
    # ---- the default hero: the painted gym
    'h1_gym': (['hero_front.png', 'group.png'],
        f'In a dim painted gym with purple walls, tall mirrors, a squat rack and kettlebells, the hanging lamps '
        f'switch on one by one with warm amber light as {HERO} walks in through the haze toward the camera and '
        'stops in the light. Low front shot.'),
    'h2_squat': (['hero_front.png', 'group.png'],
        f'In a dim painted gym with purple walls and amber lamps, {HERO} performs heavy barbell back squats in a squat '
        'rack: the bar on his shoulders, he sinks into a deep squat and drives back up powerfully, twice, chalk dust '
        'in the light. Three-quarter low angle, slow push in.'),
    'h3_ropes': (['hero_front.png', 'group.png'],
        f'In a dim painted gym with purple walls and amber lamps, {HERO} slams two heavy battle ropes in fast powerful '
        'waves, dust jumping from the floor, his muscles straining. Low side tracking shot circling him.'),
    'h4_pushups': (['hero_front.png', 'group.png'],
        f'In a dim painted gym with purple walls and amber lamps, {HERO} does fast explosive push-ups on the floor, '
        'pushing off the ground into a clap between reps, then springs up to his feet. Low ground-level shot.'),
    # ---- solo closers (no group shots: more heroes will join the roster later)
    'm5_stairs': (['meera_front.png', 'group.png'],
        f'At night in an empty stadium, {MEERA} runs up the steep concrete steps of the stands two at a time toward '
        'the camera, floodlights flaring behind her, haze in the air. Low angle from the top of the steps.'),
    'a4_pullups': (['arjun_front.png', 'group.png'],
        f'At sunrise on a mountain ledge, {ARJUN} hangs from a horizontal rocky overhang and does slow strong pull-ups, '
        'chin rising over the rock, breath fogging, clouds glowing amber below. Side angle, slow push in.'),
    'm7_hurdles': (['meera_front.png', 'group.png'],
        f'At night on a red stadium running track under hazy floodlights, {MEERA} sprints and clears three hurdles '
        'in a row with smooth powerful strides, hair flying. Low side tracking shot moving with her.'),
    'a6_rappel': (['arjun_front.png', 'group.png'],
        f'At sunrise on a sheer cliff above a sea of glowing clouds, {ARJUN}, wearing his dark quilted jacket, '
        'rappels down the rock face on a rope in long controlled bounds, boots kicking off the rock. Camera hangs '
        'beside him looking down.'),
    'h6_kettlebell': (['hero_front.png', 'group.png'],
        f'In a dim painted gym with purple walls and amber lamps, {HERO} swings a heavy kettlebell between his legs '
        'and up to chest height in powerful rhythmic swings, chalk dust in the light. Low three-quarter angle.'),
    'm6_pose': (['meera_front.png', 'group.png'],
        f'At night in the middle of a red stadium running track, {MEERA} walks up to the camera, stops, and stands '
        'tall facing it with a confident look, hair moving in the wind, floodlights flaring behind her. The camera '
        'settles on a full-body shot from head to shoes and she holds still for the last two seconds.'),
    'a5_pose': (['arjun_front.png', 'group.png'],
        f'On a mountain summit at sunrise above a sea of glowing clouds, {ARJUN} turns to face the camera and stands '
        'tall, wind in his hair. The camera settles on a full-body shot from head to boots and he holds still for '
        'the last two seconds, arms relaxed at his sides.'),
    'h5_pose': (['hero_front.png', 'group.png'],
        f'In a dim painted gym with purple walls and amber lamps, {HERO} wipes his brow, turns to face the camera '
        'and stands tall in the light of a hanging lamp, chest out. The camera settles on a full-body shot from head '
        'to shoes and he holds still for the last two seconds, arms relaxed at his sides.'),
}


def run(name):
    out = os.path.join(HERE, 'clips', name + '.mp4')
    if os.path.exists(out):
        print('skip', name)
        return True
    refs, action = SHOTS[name]
    cmd = ['gflow', 'video', 'r2v', f'{action} {STYLE}', '--model', 'veo-lite', '--aspect', '16:9',
           '--max-credits', '15', '--out-file', out]
    for r in refs:
        cmd += ['--ref', os.path.join(REF, r)]
    print('gen', name, flush=True)
    rc = subprocess.run(cmd, env={**os.environ, 'GFLOW_CLI_TELEMETRY': '0'}).returncode
    print('done' if rc == 0 else f'FAILED rc={rc}', name, flush=True)
    return rc == 0


if __name__ == '__main__':
    os.makedirs(os.path.join(HERE, 'clips'), exist_ok=True)
    names = sys.argv[1:] or list(SHOTS)
    for n in names:
        run(n)
