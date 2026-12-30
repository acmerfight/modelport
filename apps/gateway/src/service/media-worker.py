"""Read a single bounded, in-memory media container. No path or URL input."""

import base64
import io
import json
import math
import sys

import av
import numpy as np

MAX_SECONDS = 120
MAX_FRAMES = 12


class MediaFailure(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def require(ok, code="invalid_media"):
    if not ok:
        raise MediaFailure(code)


def decode(blob, kind):
    # Pin the demuxer and restrict external I/O, including nested playlists.
    formats = {
        "mp4": "mov",
        "m4a": "mov",
        "webm": "matroska",
        "mp3": "mp3",
        "wav": "wav",
        "ogg": "ogg",
        "flac": "flac",
    }
    require(kind in formats)
    if kind in ("mp4", "m4a"):
        require(blob[4:8] == b"ftyp")
    elif kind == "wav":
        require(blob.startswith(b"RIFF") and blob[8:12] == b"WAVE")
    elif kind == "mp3":
        require(
            blob.startswith(b"ID3")
            or (len(blob) > 1 and blob[0] == 255 and blob[1] & 224 == 224)
        )
    else:
        require(
            blob.startswith(
                {"webm": b"\x1aE\xdf\xa3", "ogg": b"OggS", "flac": b"fLaC"}[kind]
            )
        )
    with av.open(
        io.BytesIO(blob),
        format=formats[kind],
        options={
            "protocol_whitelist": "pipe",
            "enable_drefs": "0",
            "use_absolute_path": "0",
        },
    ) as container:
        video = next(
            (
                s
                for s in container.streams.video
                if not s.disposition & av.stream.Disposition.attached_pic
            ),
            None,
        )
        audio = next(iter(container.streams.audio), None)
        require(video is not None or audio is not None)
        require(video is None or kind in ("mp4", "webm"))
        require(len(container.streams) <= 8)
        duration = (container.duration or 0) / av.time_base
        require(0 <= duration <= MAX_SECONDS + 0.05, "media_too_long")
        if video:
            require(
                video.codec_context.width * video.codec_context.height <= 4096 * 2160,
                "media_too_large",
            )
            require(duration > 0, "media_duration_required")
        if audio:
            require(
                0 < audio.codec_context.channels <= 8
                and 0 < audio.codec_context.sample_rate <= 192000
            )
        streams = [s for s in [video, audio] if s is not None]
        for stream in streams:
            stream.codec_context.thread_count = 1
        resample = av.AudioResampler(format="s16", layout="mono", rate=16000)
        samples = bytearray()
        frames = []
        interval = max(1, duration / MAX_FRAMES)
        target = min(duration / 2, interval / 2)
        first = None
        count = 0

        def add_audio(frame):
            for block in resample.resample(frame):
                samples.extend(block.to_ndarray().tobytes())
                require(len(samples) <= 32000 * (MAX_SECONDS + 0.1), "media_too_long")

        def snapshot(frame, at):
            pic = frame.to_image()
            pic.thumbnail((768, 768))
            buf = io.BytesIO()
            pic.save(buf, format="JPEG", quality=82)
            return {
                "at": round(at, 2),
                "jpeg": base64.b64encode(buf.getvalue()).decode("ascii"),
            }

        for packet in container.demux(*streams):
            for frame in packet.decode():
                if isinstance(frame, av.AudioFrame):
                    add_audio(frame)
                    continue
                count += 1
                require(
                    count <= 7200 and frame.width * frame.height <= 4096 * 2160,
                    "media_too_large",
                )
                at = (
                    frame.time
                    if frame.time is not None
                    else (count - 1) / float(video.average_rate or 25)
                )
                if first is None:
                    first = at
                    fallback = snapshot(frame, 0)
                at -= first
                require(math.isfinite(at) and at <= MAX_SECONDS + 0.1, "media_too_long")
                if at >= target and len(frames) < MAX_FRAMES:
                    frames.append(snapshot(frame, at))
                    target += interval
        if audio:
            add_audio(None)
        if video and not frames and first is not None:
            frames.append(fallback)
        require((video is None or frames) and (audio is None or samples))
    segments = []
    if samples:
        try:
            from faster_whisper import WhisperModel

            model = WhisperModel(
                "small",
                device="cpu",
                compute_type="int8",
                cpu_threads=3,
                local_files_only=True,
            )
            wave = np.frombuffer(samples, dtype="<i2").astype(np.float32) / 32768
            if np.max(np.abs(wave)) > 0.002:
                chunks, _ = model.transcribe(
                    wave, beam_size=3, condition_on_previous_text=False, vad_filter=True
                )
                for s in chunks:
                    segments.append(
                        {
                            "start": round(s.start, 2),
                            "end": round(s.end, 2),
                            "text": s.text.strip(),
                        }
                    )
        except Exception as exc:
            raise MediaFailure("transcriber_unavailable") from exc
    return {
        "seconds": round(max(duration, len(samples) / 32000), 2),
        "frames": frames,
        "segments": segments,
        "audio": bool(samples),
    }


try:
    print(json.dumps(decode(sys.stdin.buffer.read(25 * 1024 * 1024 + 1), sys.argv[1])))
except MediaFailure as exc:
    print(json.dumps({"error": exc.code}))
except Exception:  # noqa: BLE001 - decoder diagnostics must stay inside the worker
    print(json.dumps({"error": "invalid_media"}))
