fn main() {
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/32x32.png");
    println!("cargo:rerun-if-changed=icons/128x128.png");
    println!("cargo:rerun-if-changed=tauri.conf.json");

    tauri_build::build();

    #[cfg(all(windows, target_env = "gnu"))]
    {
        if let Ok(out_dir) = std::env::var("OUT_DIR") {
            let lib_res = std::path::Path::new(&out_dir).join("libresource.a");
            if lib_res.exists() {
                println!("cargo:rustc-link-arg=-Wl,--whole-archive");
                println!("cargo:rustc-link-arg={}", lib_res.display());
                println!("cargo:rustc-link-arg=-Wl,--no-whole-archive");
            }
        }
    }
}
