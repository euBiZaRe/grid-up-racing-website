import argparse
import os
import subprocess
import sys
import zipfile
import shutil


def write_build_environment(script_dir, mode):
    env_path = os.path.join(script_dir, "build_environment.py")
    content = (
        "# Auto-generated build identity for GRiD UP Telemetry Recorder.\n"
        "# Do not edit manually during a packaged build.\n"
        f'BUILD_MODE = "{mode}"\n'
    )
    with open(env_path, "w", encoding="utf-8") as f:
        f.write(content)
    return env_path


def build(mode="production", output_dir=None, exe_name=None):
    mode = str(mode or "").strip().lower()
    if mode not in ("production", "staging"):
        raise ValueError(f"Invalid build mode: {mode!r} (must be 'production' or 'staging')")

    script_dir = os.path.dirname(os.path.abspath(__file__))
    project_root = os.path.abspath(os.path.join(script_dir, ".."))
    dist_dir = os.path.join(output_dir, "dist") if output_dir else os.path.join(script_dir, "dist")
    build_dir = os.path.join(output_dir, "build") if output_dir else os.path.join(script_dir, "build")
    spec_dir = output_dir if output_dir else script_dir
    target_name = exe_name or ("GridUpTelemetryRecorder_TEST" if mode == "staging" else "GridUpTelemetryRecorder")

    entry_point = os.path.join(script_dir, "bridge_logic.py")
    icon_ico = os.path.join(script_dir, "icon.ico")
    icon_png = os.path.join(script_dir, "icon.png")

    env_path = os.path.join(script_dir, "build_environment.py")
    original_env = None
    if os.path.exists(env_path):
        with open(env_path, "r", encoding="utf-8") as f:
            original_env = f.read()

    try:
        write_build_environment(script_dir, mode)

        cmd = [
            sys.executable,
            "-m", "PyInstaller",
            "--noconfirm",
            "--clean",
            "--onefile",
            "--windowed",
            "--name", target_name,
            f"--icon={icon_ico}",
            f"--add-data={icon_ico};.",
            f"--add-data={icon_png};.",
            f"--distpath={dist_dir}",
            f"--workpath={build_dir}",
            f"--specpath={spec_dir}",
            f"--paths={script_dir}",
            "--hidden-import=build_environment",
            "--hidden-import=pystray",
            "--hidden-import=PIL",
            "--hidden-import=PIL.Image",
            "--hidden-import=PIL.ImageDraw",
            "--hidden-import=irsdk",
            "--hidden-import=firebase_admin",
            "--hidden-import=google.cloud.firestore",
            "--hidden-import=google.cloud.storage",
            "--hidden-import=google.oauth2.id_token",
            "--hidden-import=google.auth.transport.requests",
            "--hidden-import=cryptography",
            "--hidden-import=urllib.request",
            "--hidden-import=websockets",
            entry_point
        ]

        print(f"Building {target_name}.exe (BUILD_MODE={mode}) with PyInstaller (--windowed)...")
        res = subprocess.run(cmd, cwd=script_dir)
        if res.returncode != 0:
            print(f"Build failed with code {res.returncode}")
            sys.exit(res.returncode)

        built_exe = os.path.join(dist_dir, f"{target_name}.exe")
        if not os.path.exists(built_exe):
            print(f"Error: {built_exe} not found!")
            sys.exit(1)

        print(f"Build successful: {built_exe} ({os.path.getsize(built_exe)} bytes)")

        if mode == "production" and not output_dir:
            downloads_dir = os.path.join(project_root, "downloads")
            os.makedirs(downloads_dir, exist_ok=True)
            target_exe = os.path.join(downloads_dir, f"{target_name}.exe")
            shutil.copy2(built_exe, target_exe)
            print(f"Copied to {target_exe}")

            target_zip = os.path.join(downloads_dir, f"{target_name}.zip")
            with zipfile.ZipFile(target_zip, 'w', zipfile.ZIP_DEFLATED) as z:
                z.write(target_exe, arcname=f"{target_name}.exe")
            print(f"Created archive: {target_zip} ({os.path.getsize(target_zip)} bytes)")

            shutil.rmtree(build_dir, ignore_errors=True)
            shutil.rmtree(dist_dir, ignore_errors=True)
            spec_file = os.path.join(spec_dir, f"{target_name}.spec")
            if os.path.exists(spec_file):
                os.remove(spec_file)

        print(f"[DONE] {target_name}.exe ({mode}) built successfully!")
        return built_exe
    finally:
        if original_env is not None:
            with open(env_path, "w", encoding="utf-8") as f:
                f.write(original_env)
        else:
            write_build_environment(script_dir, "production")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Build GRiD UP Telemetry Recorder executable")
    parser.add_argument("--mode", choices=("production", "staging"), default="production")
    parser.add_argument("--output-dir", default=None, help="Scratch output directory (skips downloads/ copy)")
    parser.add_argument("--name", default=None, help="Override executable base name")
    args = parser.parse_args()
    build(mode=args.mode, output_dir=args.output_dir, exe_name=args.name)
