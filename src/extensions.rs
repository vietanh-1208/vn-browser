use crate::storage::ExtensionEntry;
use serde_json::Value;
use std::fs;
use std::path::Path;

pub const BUILTIN_YT_EXT_ID: &str = "builtin-yt-adskip-speed";

pub fn default_extensions() -> Vec<ExtensionEntry> {
    vec![ExtensionEntry {
        id: BUILTIN_YT_EXT_ID.to_string(),
        name: "YouTube AdSkip & Speed Bar".to_string(),
        version: "1.0.0".to_string(),
        description: "Chặn, tự động bỏ qua quảng cáo YouTube trên PC và thêm thanh chỉnh tốc độ (0x–16x) ở góc trên bên phải video.".to_string(),
        path: "Tích hợp sẵn (yt-adskip-speed)".to_string(),
        enabled: true,
        builtin: true,
    }]
}

pub fn load_unpacked_from_dir(dir: &Path) -> Result<ExtensionEntry, String> {
    let manifest_path = dir.join("manifest.json");
    if !manifest_path.is_file() {
        return Err("Thư mục được chọn không chứa tệp manifest.json hợp lệ.".to_string());
    }
    let raw = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Không đọc được manifest.json: {}", e))?;
    let val: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("manifest.json không đúng định dạng JSON: {}", e))?;

    let name = val
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("Tiện ích chưa đặt tên")
        .to_string();
    let version = val
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("1.0.0")
        .to_string();
    let description = val
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("Tiện ích mở rộng Chrome đã giải nén (Manifest).")
        .to_string();

    let canonical = dir
        .canonicalize()
        .unwrap_or_else(|_| dir.to_path_buf())
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_string();

    let slug: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let id = format!(
        "ext-{}-{}",
        slug.trim_matches('-'),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    );

    Ok(ExtensionEntry {
        id,
        name,
        version,
        description,
        path: canonical,
        enabled: true,
        builtin: false,
    })
}

pub fn build_user_extensions_script(extensions: &[ExtensionEntry]) -> String {
    let mut blocks = Vec::new();
    for ext in extensions {
        if ext.builtin || !ext.enabled {
            continue;
        }
        let dir = Path::new(&ext.path);
        let manifest_path = dir.join("manifest.json");
        let Ok(raw) = fs::read_to_string(&manifest_path) else {
            continue;
        };
        let Ok(val) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let Some(cs_list) = val.get("content_scripts").and_then(|v| v.as_array()) else {
            continue;
        };
        for cs in cs_list {
            let matches: Vec<String> = cs
                .get("matches")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| m.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            if matches.is_empty() {
                continue;
            }
            let matches_json = serde_json::to_string(&matches).unwrap_or_else(|_| "[]".to_string());

            let mut css_combined = String::new();
            if let Some(css_files) = cs.get("css").and_then(|v| v.as_array()) {
                for cf in css_files {
                    if let Some(rel) = cf.as_str() {
                        if let Ok(content) = fs::read_to_string(dir.join(rel)) {
                            css_combined.push_str(&content);
                            css_combined.push('\n');
                        }
                    }
                }
            }

            let mut js_combined = String::new();
            if let Some(js_files) = cs.get("js").and_then(|v| v.as_array()) {
                for jf in js_files {
                    if let Some(rel) = jf.as_str() {
                        if let Ok(content) = fs::read_to_string(dir.join(rel)) {
                            js_combined.push_str(&content);
                            js_combined.push('\n');
                        }
                    }
                }
            }

            let run_at = cs
                .get("run_at")
                .and_then(|v| v.as_str())
                .unwrap_or("document_idle");
            let css_json = serde_json::to_string(&css_combined).unwrap_or_else(|_| "\"\"".to_string());

            let block = format!(
                r#"(() => {{
  const __matches = {matches_json};
  const __href = String(location && location.href ? location.href : '');
  const __ok = __matches.some((pat) => {{
    if (pat === '<all_urls>') return /^https?:\/\//i.test(__href);
    const re = new RegExp('^' + pat.replace(/[.+?^${{}}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
    return re.test(__href);
  }});
  if (!__ok) return;
  const __css = {css_json};
  const __injectCss = () => {{
    if (!__css) return;
    const root = document.head || document.documentElement;
    if (!root) return;
    const st = document.createElement('style');
    st.textContent = __css;
    root.appendChild(st);
  }};
  const __runJs = () => {{
    try {{
      {js_combined}
    }} catch (e) {{ console.warn('[VN Extension]', e); }}
  }};
  if ('{run_at}' === 'document_start') {{
    __injectCss();
    __runJs();
  }} else if (document.readyState === 'loading') {{
    document.addEventListener('DOMContentLoaded', () => {{ __injectCss(); __runJs(); }}, {{ once: true }});
  }} else {{
    __injectCss();
    __runJs();
  }}
}})();"#,
                matches_json = matches_json,
                css_json = css_json,
                js_combined = js_combined,
                run_at = run_at
            );
            blocks.push(block);
        }
    }
    blocks.join("\n")
}

#[cfg(target_os = "windows")]
pub fn pick_extension_folder() -> Option<String> {
    let script = r#"
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = "Chọn thư mục tiện ích Chrome đã giải nén (chứa manifest.json)"
$dlg.ShowNewFolderButton = $false
if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    Write-Output $dlg.SelectedPath
}
"#;
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-STA", "-Command", script])
        .output()
        .ok()?;
    let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if path.is_empty() { None } else { Some(path) }
}

#[cfg(not(target_os = "windows"))]
pub fn pick_extension_folder() -> Option<String> {
    None
}
