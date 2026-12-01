#[cfg(windows)]
fn normalize_out_dir_for_windres() {
    use std::os::windows::process::CommandExt;

    if let Ok(out_dir) = std::env::var("OUT_DIR") {
        if out_dir.contains(' ') {
            if let Ok(output) = std::process::Command::new("cmd")
                .arg("/C")
                .raw_arg(format!("for %I in (\"{out_dir}\") do @echo %~sI"))
                .output()
            {
                if output.status.success() {
                    let short = String::from_utf8_lossy(&output.stdout).trim().to_string();
                    if !short.is_empty()
                        && !short.contains(' ')
                        && std::path::Path::new(&short).exists()
                    {
                        std::env::set_var("OUT_DIR", short);
                    }
                }
            }
        }
    }
}

fn main() {
    #[cfg(windows)]
    normalize_out_dir_for_windres();

    tauri_build::build();

    #[cfg(windows)]
    if let Ok(out_dir) = std::env::var("OUT_DIR") {
        let libresource = std::path::Path::new(&out_dir).join("libresource.a");
        if libresource.exists() {
            println!("cargo:rustc-link-arg={}", libresource.display());
        }
    }
}
