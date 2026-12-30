"""Build deterministic test patterns, make speech, extract frames and transcribe locally on macOS."""

import json
import subprocess
from pathlib import Path

import imageio_ffmpeg
from PIL import Image, ImageDraw, ImageFont

base = Path("audit-results/multimodal").resolve()
base.mkdir(parents=True, exist_ok=True)
fontpath = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"
ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()


def ff(*args):
    subprocess.run([ffmpeg, "-loglevel", "error", "-y", *args], check=True, timeout=120, cwd=base)


def card(code, shape, color):
    img = Image.new("RGB", (800, 448), "#faf7ef")
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle((22, 22, 778, 426), 24, outline="#172d40", width=5)
    if shape == "triangle":
        draw.polygon([(196, 116), (96, 315), (296, 315)], fill=color)
    if shape == "circle":
        draw.ellipse((92, 120, 300, 328), fill=color)
    if shape == "square":
        draw.rectangle((95, 123, 297, 325), fill=color)
    draw.text(
        (510, 222),
        code,
        font=ImageFont.truetype(fontpath, 90),
        anchor="mm",
        fill="#152a3e",
    )
    return img


card("KX-572", "triangle", "#1854E4").save(base / "card.png")
card("RB-381", "circle", "#e43225").save(base / "second.jpg", quality=92)
frames = [
    card("PN-284", "circle", "#119657"),
    card("TM-639", "square", "#235ce4"),
    card("JV-417", "triangle", "#dd2426"),
]
subprocess.run(
    [
        "say",
        "-v",
        "Samantha",
        "-r",
        "142",
        "-o",
        "voice.aiff",
        "The hidden password is silver mountain. The train leaves at seven.",
    ],
    cwd=base,
    check=True,
    timeout=120,
)
ff("-i", "voice.aiff", "-ar", "16000", "-ac", "1", "voice.wav")
(base / "voice.aiff").unlink()
subprocess.run(
    [
        ffmpeg,
        "-loglevel",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        "800x448",
        "-r",
        "1/2",
        "-i",
        "pipe:0",
        "-i",
        "voice.wav",
        "-vf",
        "fps=24",
        "-pix_fmt",
        "yuv420p",
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        "-t",
        "6",
        "clip.mp4",
    ],
    input=b"".join(f.tobytes() for f in frames),
    cwd=base,
    check=True,
    timeout=120,
)
for n in [1, 3, 5]:
    ff("-ss", str(n), "-i", "clip.mp4", "-frames:v", "1", f"frame-{n}.png")
ff("-i", "clip.mp4", "-vn", "-ar", "16000", "-ac", "1", "clip-audio.wav")


def transcribe():
    import wave

    import numpy as np
    from faster_whisper import WhisperModel

    model = WhisperModel(
        "small", device="cpu", compute_type="int8", local_files_only=True, cpu_threads=4
    )
    text = {}
    for name in ["voice.wav", "clip-audio.wav"]:
        with wave.open(str(base / name), "rb") as wav:
            assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (
                16000,
                1,
                2,
            )
            samples = (
                np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(
                    np.float32
                )
                / 32768
            )
        segments, _ = model.transcribe(samples, language="en", beam_size=3)
        text[name] = " ".join(s.text.strip() for s in segments)
    (base / "transcript.json").write_text(json.dumps(text, indent=2) + "\n")
    print(text)


transcribe()
