use std::sync::Mutex;

use serde::Serialize;
#[cfg(target_os = "linux")]
use tauri::Manager;
use tauri::{RunEvent, State};

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Default)]
struct VirtualMicState(Mutex<Option<u32>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VirtualMicDevice {
    name: String,
    sink_name: String,
    source_name: String,
    sink_label: String,
    source_label: String,
}

fn validate_device_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty()
        || name.chars().count() > 48
        || !name
            .chars()
            .all(|character| character.is_alphanumeric() || " -_.".contains(character))
    {
        return Err(
            "Le nom doit contenir 1 à 48 lettres, chiffres, espaces, points, tirets ou soulignés."
                .into(),
        );
    }

    Ok(name.to_owned())
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn device_slug(name: &str) -> String {
    let mut slug = String::new();
    let mut previous_separator = false;

    for character in name.chars().take(32) {
        if character.is_ascii_alphanumeric() {
            slug.push(character.to_ascii_lowercase());
            previous_separator = false;
        } else if !previous_separator && !slug.is_empty() {
            slug.push('_');
            previous_separator = true;
        }
    }

    while slug.ends_with('_') {
        slug.pop();
    }

    if slug.is_empty() {
        "voice".into()
    } else {
        slug
    }
}

#[cfg(target_os = "linux")]
fn run_pactl(arguments: &[&str]) -> Result<std::process::Output, String> {
    std::process::Command::new("pactl")
        .args(arguments)
        .output()
        .map_err(|error| {
            format!("pactl est introuvable. Installez PipeWire-Pulse ou PulseAudio : {error}")
        })
}

#[cfg(target_os = "linux")]
fn require_pactl_success(
    output: std::process::Output,
    action: &str,
) -> Result<std::process::Output, String> {
    if output.status.success() {
        return Ok(output);
    }

    let detail = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    Err(if detail.is_empty() {
        format!("Impossible de {action} le périphérique audio.")
    } else {
        format!("Impossible de {action} le périphérique audio : {detail}")
    })
}

#[cfg(target_os = "linux")]
fn unload_module(module_id: u32) -> Result<(), String> {
    let output = run_pactl(&["unload-module", &module_id.to_string()])?;
    require_pactl_success(output, "supprimer")?;
    Ok(())
}

#[cfg(target_os = "linux")]
fn cleanup_failed_creation(module_id: u32, error: String) -> String {
    match unload_module(module_id) {
        Ok(()) => error,
        Err(cleanup_error) => {
            format!("{error} Le nettoyage du périphérique a aussi échoué : {cleanup_error}")
        }
    }
}

#[cfg(target_os = "linux")]
fn create_linux_virtual_microphone(
    name: String,
    state: &VirtualMicState,
) -> Result<VirtualMicDevice, String> {
    let mut active_module = state
        .0
        .lock()
        .map_err(|_| "L’état du périphérique virtuel est indisponible.".to_owned())?;
    if let Some(module_id) = *active_module {
        unload_module(module_id)?;
        *active_module = None;
    }

    let suffix = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| format!("Impossible de créer un identifiant unique : {error}"))?
        .as_nanos()
        % 1_000_000_000;
    let sink_name = format!(
        "voxpilot_{}_{}_{}",
        device_slug(&name),
        std::process::id(),
        suffix
    );
    let source_name = format!("{sink_name}.monitor");
    let label = format!("VoxPilot - {name}");

    let loaded = run_pactl(&[
        "load-module",
        "module-null-sink",
        &format!("sink_name={sink_name}"),
    ])?;
    let loaded = require_pactl_success(loaded, "créer")?;
    let module_id = String::from_utf8_lossy(&loaded.stdout)
        .trim()
        .parse::<u32>()
        .map_err(|error| {
            format!("PulseAudio a renvoyé un identifiant de module invalide : {error}")
        })?;

    let sink_property = format!("device.description={label}");
    let sink_result = run_pactl(&["update-sink-proplist", &sink_name, &sink_property])
        .and_then(|output| require_pactl_success(output, "nommer"));
    if let Err(error) = sink_result {
        return Err(cleanup_failed_creation(module_id, error));
    }

    let source_property = format!("device.description={label}");
    let source_result = run_pactl(&["update-source-proplist", &source_name, &source_property])
        .and_then(|output| require_pactl_success(output, "nommer"));
    if let Err(error) = source_result {
        return Err(cleanup_failed_creation(module_id, error));
    }

    *active_module = Some(module_id);
    Ok(VirtualMicDevice {
        name,
        sink_name,
        source_name,
        sink_label: label.clone(),
        source_label: label,
    })
}

#[cfg(target_os = "linux")]
fn remove_linux_virtual_microphone(state: &VirtualMicState) -> Result<(), String> {
    let mut active_module = state
        .0
        .lock()
        .map_err(|_| "L’état du périphérique virtuel est indisponible.".to_owned())?;
    if let Some(module_id) = *active_module {
        unload_module(module_id)?;
        *active_module = None;
    }

    Ok(())
}

#[tauri::command]
fn create_virtual_microphone(
    name: String,
    state: State<'_, VirtualMicState>,
) -> Result<VirtualMicDevice, String> {
    let name = validate_device_name(&name)?;

    #[cfg(target_os = "linux")]
    {
        create_linux_virtual_microphone(name, &state)
    }

    #[cfg(not(target_os = "linux"))]
    {
        let _ = (name, state);
        Err("La création directe est disponible sous Linux avec PipeWire-Pulse ou PulseAudio. Windows et macOS exigent un pilote audio signé; Android interdit les micros virtuels aux applications ordinaires.".into())
    }
}

#[tauri::command]
fn remove_virtual_microphone(state: State<'_, VirtualMicState>) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        remove_linux_virtual_microphone(&state)
    }

    #[cfg(not(target_os = "linux"))]
    {
        let _ = state;
        Err("La suppression de ce périphérique virtuel n’est pas prise en charge sur cette plateforme.".into())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(VirtualMicState::default())
        .invoke_handler(tauri::generate_handler![
            create_virtual_microphone,
            remove_virtual_microphone
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app_handle, event| {
            if matches!(event, RunEvent::Exit) {
                #[cfg(target_os = "linux")]
                {
                    let state = _app_handle.state::<VirtualMicState>();
                    if let Err(error) = remove_linux_virtual_microphone(&state) {
                        eprintln!("Nettoyage du micro virtuel impossible : {error}");
                    }
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{device_slug, validate_device_name};

    #[test]
    fn trims_and_accepts_a_readable_device_name() {
        assert_eq!(
            validate_device_name("  Voix de jeu  ").unwrap(),
            "Voix de jeu"
        );
    }

    #[test]
    fn rejects_empty_long_and_shell_sensitive_names() {
        assert!(validate_device_name("  ").is_err());
        assert!(validate_device_name(&"a".repeat(49)).is_err());
        assert!(validate_device_name("voix; reboot").is_err());
    }

    #[test]
    fn creates_a_safe_sink_identifier() {
        assert_eq!(device_slug("Voix de jeu"), "voix_de_jeu");
        assert_eq!(device_slug("音声"), "voice");
    }
}
