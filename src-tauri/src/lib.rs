//! Zennex desktop host (Tauri).
//!
//! Audit §2.1 lives here: only a desktop process can launch a specific
//! Windows browser executable with a specific profile. The extension
//! alone cannot reopen a Brave Profile 1 tab from Chrome.
//!
//! Commands:
//! - load_vault / save_vault: the local vault JSON in app-data.
//! - list_profiles: read-only discovery of Chromium/Firefox profiles.
//! - launch_in_profile: spawn the original browser+profile with URLs.

use serde::Serialize;
use std::collections::BTreeMap;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::path::BaseDirectory;
use tauri::{Manager, RunEvent};

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ProfileRef {
    browser_id: String,
    profile_dir: String,
    profile_label: String,
    executable_path: Option<String>,
}

fn vault_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app data dir unavailable: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create app data dir: {e}"))?;
    Ok(dir.join("vault.json"))
}

#[tauri::command]
fn load_vault(app: tauri::AppHandle) -> Option<String> {
    let path = vault_path(&app).ok()?;
    std::fs::read_to_string(path).ok()
}

#[tauri::command]
fn save_vault(app: tauri::AppHandle, contents: String) -> Result<(), String> {
    // Validate JSON before persisting so a bad write cannot corrupt the vault.
    serde_json::from_str::<serde_json::Value>(&contents)
        .map_err(|e| format!("refusing to save invalid vault JSON: {e}"))?;
    let path = vault_path(&app)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, contents).map_err(|e| format!("cannot write vault: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("cannot replace vault: {e}"))
}

fn env_path(var: &str) -> Option<PathBuf> {
    std::env::var_os(var).map(PathBuf::from)
}

fn first_existing(candidates: &[PathBuf]) -> Option<PathBuf> {
    candidates.iter().find(|p| p.exists()).cloned()
}

fn chromium_executable(browser_id: &str) -> Option<PathBuf> {
    let pf = env_path("ProgramFiles")?;
    let pf86 = env_path("ProgramFiles(x86)")?;
    let rel = match browser_id {
        "chrome" => vec![pf.join(r"Google\Chrome\Application\chrome.exe"), pf86.join(r"Google\Chrome\Application\chrome.exe")],
        "brave" => vec![pf.join(r"BraveSoftware\Brave-Browser\Application\brave.exe"), pf86.join(r"BraveSoftware\Brave-Browser\Application\brave.exe")],
        "edge" => vec![pf.join(r"Microsoft\Edge\Application\msedge.exe"), pf86.join(r"Microsoft\Edge\Application\msedge.exe")],
        _ => vec![],
    };
    first_existing(&rel)
}

fn firefox_executable() -> Option<PathBuf> {
    let pf = env_path("ProgramFiles")?;
    let pf86 = env_path("ProgramFiles(x86)")?;
    first_existing(&[
        pf.join(r"Mozilla Firefox\firefox.exe"),
        pf86.join(r"Mozilla Firefox\firefox.exe"),
    ])
}

/// Chromium keeps profile display names in `User Data\Local State`
/// under profile.info_cache.<directory>.name. Read-only parse.
fn chromium_profiles(browser_id: &str, user_data: &Path) -> Vec<ProfileRef> {
    let exe = chromium_executable(browser_id);
    let mut out = Vec::new();
    let local_state = user_data.join("Local State");
    let names: BTreeMap<String, String> = std::fs::read_to_string(&local_state)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|v| {
            let cache = v.get("profile")?.get("info_cache")?.as_object()?;
            let mut map = BTreeMap::new();
            for (dir, info) in cache {
                let name = info.get("name").and_then(|n| n.as_str()).unwrap_or(dir).to_string();
                map.insert(dir.clone(), name);
            }
            Some(map)
        })
        .unwrap_or_default();

    if names.is_empty() {
        // Fall back to profile folders actually on disk.
        if let Ok(entries) = std::fs::read_dir(user_data) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name == "Default" || name.starts_with("Profile ") {
                    out.push(ProfileRef {
                        browser_id: browser_id.to_string(),
                        profile_dir: name.clone(),
                        profile_label: name,
                        executable_path: exe.as_ref().map(|p| p.to_string_lossy().to_string()),
                    });
                }
            }
        }
    } else {
        for (dir, label) in names {
            out.push(ProfileRef {
                browser_id: browser_id.to_string(),
                profile_dir: dir,
                profile_label: label,
                executable_path: exe.as_ref().map(|p| p.to_string_lossy().to_string()),
            });
        }
    }
    out.sort_by(|a, b| a.profile_dir.cmp(&b.profile_dir));
    out
}

fn firefox_profiles() -> Vec<ProfileRef> {
    let exe = firefox_executable();
    let Some(appdata) = env_path("APPDATA") else { return vec![] };
    let ini = appdata.join(r"Mozilla\Firefox\profiles.ini");
    let Ok(text) = std::fs::read_to_string(&ini) else { return vec![] };
    let mut out = Vec::new();
    let mut current_name: Option<String> = None;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') { current_name = None; }
        if let Some(rest) = line.strip_prefix("Name=") { current_name = Some(rest.trim().to_string()); }
        if let Some(name) = &current_name {
            if line.starts_with("Name=") {
                out.push(ProfileRef {
                    browser_id: "firefox".to_string(),
                    profile_dir: name.clone(),
                    profile_label: name.clone(),
                    executable_path: exe.as_ref().map(|p| p.to_string_lossy().to_string()),
                });
            }
        }
    }
    out
}

#[tauri::command]
fn list_profiles() -> Vec<ProfileRef> {
    let mut profiles = Vec::new();
    if let Some(local) = env_path("LOCALAPPDATA") {
        profiles.extend(chromium_profiles("chrome", &local.join(r"Google\Chrome\User Data")));
        profiles.extend(chromium_profiles("brave", &local.join(r"BraveSoftware\Brave-Browser\User Data")));
        profiles.extend(chromium_profiles("edge", &local.join(r"Microsoft\Edge\User Data")));
    }
    profiles.extend(firefox_profiles());
    profiles
}

/// Launch URLs in their ORIGINAL browser + profile (audit §2.1).
/// Chromium: `<exe> --profile-directory="<dir>" [--new-window] <urls>`
/// Firefox:  `<exe> -P "<profile name>" [-new-window] <urls>`
/// Errors are returned to the UI — we never silently fall back to the
/// system default browser (audit §3).
#[tauri::command]
fn launch_in_profile(
    browser_id: String,
    profile_dir: String,
    executable_path: Option<String>,
    urls: Vec<String>,
    new_window: bool,
) -> Result<String, String> {
    if urls.is_empty() {
        return Err("no URLs to open".to_string());
    }
    // Audit v2 §5: only safe web URLs. Arguments are passed as argv
    // (no shell), and anything non-http(s) is refused outright.
    for url in &urls {
        let lower = url.to_ascii_lowercase();
        if !(lower.starts_with("http://") || lower.starts_with("https://")) {
            return Err(format!("refusing to open non-web URL: {url}"));
        }
    }
    let exe: PathBuf = match executable_path {
        Some(p) if !p.trim().is_empty() && Path::new(&p).exists() => PathBuf::from(p),
        _ => {
            let found = if browser_id == "firefox" { firefox_executable() } else { chromium_executable(&browser_id) };
            found.ok_or_else(|| format!("{browser_id} is not installed on this PC (no executable found); refusing to open in the default browser"))?
        }
    };

    let mut cmd = Command::new(&exe);
    if browser_id == "firefox" {
        cmd.arg("-P").arg(&profile_dir);
        if new_window { cmd.arg("-new-window"); }
    } else {
        cmd.arg(format!("--profile-directory={profile_dir}"));
        if new_window { cmd.arg("--new-window"); }
    }
    for url in &urls {
        cmd.arg(url);
    }
    cmd.spawn()
        .map_err(|e| format!("could not launch {}: {e}", exe.display()))?;
    Ok(format!("launched {} tab(s) in {browser_id} profile {profile_dir}", urls.len()))
}

// The local bridge (scripts/bridge-server.mjs) is bundled as a resource and
// auto-started by the app, so the exe "just works" after a reboot: no
// terminal, no dev server, no manual `npm run bridge`. If a bridge is
// already listening on 17321 (e.g. started manually), we leave it alone.
// The spawned bridge's vault lives in app-data (bridge-store.json), NOT in
// the project folder, which keeps the source tree free of working data.
struct BridgeChild(Mutex<Option<Child>>);

fn find_node_on_path() -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&paths) {
        let candidate = dir.join("node.exe");
        if candidate.exists() {
            return Some(candidate);
        }
    }
    None
}

/// Node's module loader dies on verbatim (`\\?\`) paths that
/// current_exe()/resolve() can produce on Windows; strip the prefix.
fn plain_path(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p.to_path_buf()
    }
}

fn bridge_log(data_dir: &Path, msg: &str) {
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(data_dir.join("zennex.log")) {
        let _ = writeln!(f, "{msg}");
    }
}

fn spawn_bridge(app: &tauri::AppHandle) {
    let data_dir = match app.path().app_data_dir() {
        Ok(d) => d,
        Err(_) => return,
    };
    let _ = std::fs::create_dir_all(&data_dir);
    if TcpStream::connect("127.0.0.1:17321").is_ok() {
        bridge_log(&data_dir, "bridge: port 17321 already busy (external bridge in use), not spawning");
        return; // an external bridge is already running; use it as-is
    }
    let Some(node) = find_node_on_path() else {
        bridge_log(&data_dir, "bridge: Node.js not found on PATH; sync unavailable (app still works standalone)");
        return;
    };
    // Resolve the bundled script: resource dir first, then exe-dir fallbacks
    // (running unbundled from target\release lays resources beside the exe).
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(p) = app.path().resolve("bridge/bridge-server.mjs", BaseDirectory::Resource) {
        candidates.push(p);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("bridge").join("bridge-server.mjs"));
            candidates.push(dir.join("resources").join("bridge").join("bridge-server.mjs"));
        }
    }
    let Some(script) = candidates.into_iter().find(|p| p.exists()) else {
        bridge_log(&data_dir, "bridge: bundled bridge-server.mjs not found in any resource location");
        return;
    };
    let script = plain_path(&script);
    let store_file = plain_path(&data_dir.join("bridge-store.json"));
    match Command::new(&node)
        .arg(&script)
        .env("ZENNEX_BRIDGE_FILE", &store_file)
        .env("ZENNEX_BRIDGE_PORT", "17321")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => {
            bridge_log(&data_dir, &format!("bridge: spawned node pid {} script {}", child.id(), script.display()));
            let _ = app.manage(BridgeChild(Mutex::new(Some(child))));
        }
        Err(e) => bridge_log(&data_dir, &format!("bridge: spawn failed: {e}")),
    }
}

pub fn run() {
    let app = tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle().clone();
            spawn_bridge(&handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            load_vault,
            save_vault,
            list_profiles,
            launch_in_profile
        ])
        .build(tauri::generate_context!())
        .expect("error while building Zennex desktop app");
    app.run(|handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            if let Some(state) = handle.try_state::<BridgeChild>() {
                if let Ok(mut guard) = state.0.lock() {
                    if let Some(mut child) = guard.take() {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
            }
        }
    });
}
