//! Multi-track video editor: import, project files and rendering.

pub mod audio;
pub mod commands;
pub mod compositor;
pub mod media;
pub mod model;
pub mod render;
#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};
use std::process::Command;

fn ffmpeg_path() -> Result<PathBuf, String> {
    crate::encoding::locate_ffmpeg().ok_or_else(|| "FFmpeg was not found. Please install FFmpeg first.".to_string())
}

/// A command that does not flash a console window.
fn command(program: &Path) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

/// Runs a command to the end and returns its output, or its error text.
fn run(mut cmd: Command) -> Result<Vec<u8>, String> {
    let out = cmd.output().map_err(|e| format!("FFmpeg could not start: {}", e))?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}
