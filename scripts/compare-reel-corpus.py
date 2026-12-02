"""Compare headless Video Editor renders against the original Clip Studio MP4s.

Input is the temp directory reported by smoke-reel-corpus.cjs. Render selected
projects there as <id>.editor.mp4 before running. Requires ffmpeg, ffprobe,
NumPy and Pillow. Reads reference material without writing into Clip Studio.
"""
import argparse
import json
import math
from collections import defaultdict
from pathlib import Path
import subprocess

import numpy as np
from PIL import Image, ImageDraw, ImageFont

FPS = 30
WIDTH, HEIGHT = 270, 480


def execute(command):
    return subprocess.run(command, check=True, stdout=subprocess.PIPE).stdout


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def video_length(path):
    return float(execute(["ffprobe", "-v", "error", "-select_streams", "v:0",
                          "-show_entries", "stream=duration", "-of", "csv=p=0", str(path)]))


def extract(path, frames):
    selected = "+".join(f"eq(n,{frame})" for frame in frames)
    output = execute(["ffmpeg", "-v", "error", "-threads", "2", "-filter_threads", "2", "-i", str(path),
                      "-an", "-vf", f"select='{selected}',scale={WIDTH}:{HEIGHT}:flags=area",
                      "-fps_mode", "passthrough", "-c:v", "rawvideo", "-threads", "1",
                      "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"])
    result = np.frombuffer(output, dtype=np.uint8).reshape((-1, HEIGHT, WIDTH, 3))
    if len(result) != len(frames):
        raise ValueError(f"{path.name}: extracted {len(result)} of {len(frames)} expected frames")
    return result


def ssim(a, b):
    # Local luminance SSIM, 8x8 windows at a 4px stride, using C1/C2 at
    # nominal 8-bit range. RGB conversion is the same for both inputs.
    weights = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    a = np.lib.stride_tricks.sliding_window_view(a @ weights, (8, 8))[::4, ::4]
    b = np.lib.stride_tricks.sliding_window_view(b @ weights, (8, 8))[::4, ::4]
    mean_a, mean_b = a.mean(axis=(2, 3)), b.mean(axis=(2, 3))
    var_a = (a * a).mean(axis=(2, 3)) - mean_a ** 2
    var_b = (b * b).mean(axis=(2, 3)) - mean_b ** 2
    covariance = (a * b).mean(axis=(2, 3)) - mean_a * mean_b
    c1, c2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    return float((((2 * mean_a * mean_b + c1) * (2 * covariance + c2)) /
                  ((mean_a ** 2 + mean_b ** 2 + c1) * (var_a + var_b + c2))).mean())


def features(doc, through):
    bins = defaultdict(set)
    chosen = {}
    section_starts = set()
    overlay_spans = [(clip["start"], clip.get("end", clip["start"] + clip.get("outPoint", 0)))
                     for track in doc["tracks"]
                     if track["id"] == "reel-title" or track["id"].startswith("reel-images-")
                     for clip in track["clips"]]
    for track in doc["tracks"]:
        for clip in track["clips"]:
            piece = clip.get("origin", {}).get("ref", "")
            start = clip["start"]
            end = clip.get("end", start + clip.get("outPoint", 0) - clip.get("inPoint", 0))
            mid = (start + end) / 2
            if track["id"] == "reel-video" and piece.startswith("tramos:"):
                section = piece.split("/")[0]
                if section not in section_starts:
                    section_starts.add(section)
                    bins["tramos"].update((start, start + 1 / FPS))
                uncovered = not any(a <= mid < b for a, b in overlay_spans)
                if clip.get("keyframes"):
                    bins["inclinados"].add(mid)
                elif end - start > 0.15 and uncovered:
                    bins["encuadre"].add(mid)
                label = clip.get("origin", {}).get("label", "")
                if "Encuadre temporal" in label and uncovered:
                    bins["encuadres"].add(mid)
                if "Zoom / paneo" in label and uncovered:
                    bins["zooms"].add(mid)
                if (clip.get("adjust") or {}).get("gamma"):
                    bins["gamma"].add(mid)
            if track["id"] == "reel-subtitles":
                bins["subs+personas"].add((start + end) / 2)
            if track["id"] == "reel-title":
                bins["titulo"].update((start + 0.05, (start + end) / 2))
            if track["id"].startswith("reel-images-"):
                bins["imagenes"].add((start + end) / 2)
            if track["id"] == "reel-vignettes":
                bins["vinetas"].add((start + end) / 2)
            if piece == "salida/cola":
                bins["salida.cola"].add((start + end) / 2)
            if piece == "salida/fundido":
                bins["salida.fundido"].add((start + end) / 2)
    for label, times in bins.items():
        allowed = sorted(set(round(t * FPS) for t in times if 0 <= round(t * FPS) < through))
        # Cover sparse features and take at most 12 deterministic samples
        # of ubiquitous ones such as subtitle clips.
        positions = np.linspace(0, len(allowed) - 1, min(12, len(allowed)), dtype=int)
        if len(positions):
            chosen[label] = [allowed[index] for index in positions]
    chosen["fijo"] = list(map(int, np.linspace(0, through - 1, 10)))
    return chosen


def audio(path):
    return np.frombuffer(execute(["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-ac", "2",
                                  "-ar", "16000", "-f", "f32le", "pipe:1"]), dtype="<f4").reshape((-1, 2))


def measure_sounds(doc, reference, editor):
    clips = [clip for track in doc["tracks"] if track["id"].startswith("reel-sounds") for clip in track["clips"]]
    if not clips:
        return []
    before, after = audio(reference), audio(editor)
    results = []
    for clip in clips:
        start = round(clip["start"] * 16000)
        end = min(len(before), len(after), start + round((clip["outPoint"] - clip["inPoint"]) * 16000))
        ref, out = before[start:end], after[start:end]
        db = lambda signal: 10 * math.log10(max(1e-12, float(np.mean(signal ** 2))))
        if len(ref):
            fit = np.corrcoef(ref.reshape(-1), out.reshape(-1))[0, 1]
            results.append({"ref": clip["origin"]["ref"], "label": clip["origin"]["label"], "start": clip["start"],
                            "gain": clip["volume"], "rmsReferenceDb": db(ref), "rmsEditorDb": db(out),
                            "correlation": float(fit) if math.isfinite(fit) else None})
    return results


def make_sheet(path, title, columns, first, second, scores, durations):
    w, h = 180, 320
    gap, margin, header = 6, 16, 70
    sheet = Image.new("RGB", (max(630, len(columns) * (w + gap) - gap + margin * 2), header + 2 * (h + 40)),
                      "#18191c")
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default(size=16)
    draw.text((margin, 14), title, font=ImageFont.load_default(size=24), fill="#ffffff")
    draw.text((margin, 45), f"Arriba HyperFrames {durations[0]:.3f} s  |  Abajo Video Editor {durations[1]:.3f} s",
              font=font, fill="#e0e0e0")
    for i, (frame, label) in enumerate(columns):
        x = margin + i * (w + gap)
        draw.text((x, header), f"{frame / FPS:.3f} s  {label}", font=font, fill="#ffe269")
        for row, images in enumerate((first, second)):
            sheet.paste(Image.fromarray(images[frame]).resize((w, h)), (x, header + 24 + row * (h + 16)))
        draw.text((x, header + 2 * (h + 16) + 16), f"SSIM Y {scores[frame]:.3f}", font=font, fill="#ffffff")
    sheet.save(path, quality=93)


def compare(row, editor, sheet_dir):
    reference = Path(row["folder"]) / "reel.mp4"
    doc = read_json(Path(row["project"]))
    durations = video_length(reference), video_length(editor)
    frames_per_bin = features(doc, round(min(durations) * FPS))
    frames = sorted({frame for values in frames_per_bin.values() for frame in values})
    first, second = extract(reference, frames), extract(editor, frames)
    scores = {frame: ssim(a, b) for frame, a, b in zip(frames, first, second)}
    columns = {}
    for label in ("titulo", "vinetas", "inclinados", "imagenes", "zooms", "encuadres", "salida.fundido", "salida.cola"):
        values = frames_per_bin.get(label)
        if values:
            columns.setdefault(values[len(values) // 2], label)
    for index in (0, 2, 4, 6, 8, 9):
        columns.setdefault(frames_per_bin["fijo"][index], "")
    path = sheet_dir / (row["id"] + ".jpg")
    make_sheet(path, row["id"], sorted(columns.items()), dict(zip(frames, first)), dict(zip(frames, second)),
               scores, durations)
    return {"id": row["id"], "referenceSeconds": durations[0], "editorSeconds": durations[1],
            "deltaFrames": round((durations[1] - durations[0]) * FPS),
            "meanSsim": float(np.mean(list(scores.values()))), "minSsim": min(scores.values()),
            "features": {key: [{"frame": f, "ssim": scores[f]} for f in values] for key, values in frames_per_bin.items()},
            "sounds": measure_sounds(doc, reference, editor), "sheet": path.name}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("work", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    results = []
    for row in read_json(args.work / "corpus.json"):
        editor = args.work / (row["id"] + ".editor.mp4")
        if editor.is_file():
            result = compare(row, editor, args.output)
            results.append(result)
            print(f'{row["id"]}: {result["deltaFrames"]:+d} frames, SSIM {result["meanSsim"]:.4f}', flush=True)
    (args.output / "paridad.json").write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
