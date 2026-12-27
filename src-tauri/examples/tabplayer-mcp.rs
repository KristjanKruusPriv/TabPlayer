//! Offline jobs and a dedicated, windowless practice transport for the local MCP server.
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    io::{self, BufRead},
    path::{Path, PathBuf},
    sync::{Arc, atomic::AtomicBool},
};
use tabplayer_lib::{
    app_settings,
    audio::{
        audition::{AuditionNote, AuditionRequest, render_clip},
        cabinet_ir,
        decode::decode_audio,
        device::{AudioService, PracticeSettings, TransportCommand},
        gp8_soundbanks, nam_library,
        plan::{PlanTrack, PlaybackPlan},
        renderer::Renderer,
        resources::AudioResources,
        tonality::transposed_plan,
        transcribe::{CachedDiAnalysis, DiDecodeParams},
        voices::resource_requests,
        waveform::reduce_waveform,
    },
    drum_map_file,
    export::{
        audio::{AudioExportCommand, AudioExportRender},
        pdf::{self, SvgPage},
        png, stems, svg, wav,
    },
    harmony::HarmonyLibraryEntry,
    harmony_library,
    plugins::{
        library::PluginLibrary,
        service::{PluginPaths, PluginService, SlotRequest},
        status::PluginStatus,
    },
    prepare_export_backing,
    project::{EditCommand, Project},
    settings::{DocumentSettings, DrumMapRef, SlotKind},
    style_library, tuning_library,
};

#[derive(Deserialize)]
#[serde(tag = "job", rename_all = "camelCase", deny_unknown_fields)]
enum Job {
    Validate {
        project: Box<Project>,
    },
    AudioInfo {
        path: PathBuf,
    },
    Waveform {
        backing: String,
        buckets: usize,
    },
    ReadDrumMap {
        path: PathBuf,
    },
    RenderDrumMap {
        name: String,
        map: DrumMapRef,
    },
    Tunings {
        entry: Option<tuning_library::SavedTuning>,
    },
    Styles {
        entry: Option<Box<style_library::SavedStyle>>,
    },
    Harmony {
        entry: Option<Box<HarmonyLibraryEntry>>,
    },
    RemoveEntry {
        library: String,
        id: String,
    },
    Soundbanks {
        settings: Option<app_settings::SoundbankSettings>,
    },
    SoundStatus {
        ir: Vec<String>,
        nam: Vec<String>,
    },
    Library,
    Plugin {
        class_id: String,
        percussion: bool,
    },
    ImportSound {
        path: PathBuf,
        cabinet: bool,
    },
    Pages {
        directory: PathBuf,
        format: String,
        pages: Vec<SvgPage>,
        dpi: u32,
    },
    Audio {
        path: PathBuf,
        input: Box<Audio>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Audio {
    plan: PlaybackPlan,
    settings: DocumentSettings,
    request: AudioExportCommand,
    backing: Option<String>,
    states: HashMap<String, String>,
    stems: bool,
    semitones: i8,
}

fn decode(value: &str) -> Result<Vec<u8>, String> {
    STANDARD.decode(value).map_err(|e| e.to_string())
}

fn data_dir() -> Result<PathBuf, String> {
    std::env::var_os("TABPLAYER_MCP_DATA")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or_else(|| "Set TABPLAYER_MCP_DATA to an absolute TabPlayer data folder.".into())
}

fn plugin_paths() -> Result<PluginPaths, String> {
    let helper = std::env::var_os("TABPLAYER_MCP_PLUGIN_HOST").ok_or(
        "Set TABPLAYER_MCP_PLUGIN_HOST to the trusted TabPlayer plug-in helper to enable VST3.",
    )?;
    let library_dir = data_dir()?.join("plugins");
    Ok(PluginPaths {
        helper: helper.into(),
        consent_file: library_dir.join("consent.json"),
        library_dir,
    })
}

// Project files omit the default effect kind. MCP needs a name for both kinds.
fn plugin_kind(kind: SlotKind) -> &'static str {
    match kind {
        SlotKind::Effect => "effect",
        SlotKind::Instrument => "instrument",
    }
}

fn plugin_slots(
    plan: &PlaybackPlan,
    settings: &DocumentSettings,
    states: &HashMap<String, String>,
    selected: impl Fn(&str) -> bool,
) -> Result<Vec<SlotRequest>, String> {
    let mut slots = Vec::new();
    for track in plan.tracks.iter().filter(|t| selected(&t.id)) {
        if let Some(slot) = settings
            .sounds
            .get(&track.id)
            .and_then(|s| s.plugin.as_ref())
            .filter(|s| s.active)
        {
            let state = states.get(&slot.state).ok_or("Missing plug-in state.")?;
            slots.push(SlotRequest {
                track_id: track.id.clone(),
                percussion: track.percussion,
                slot: slot.clone(),
                state: decode(state)?.into(),
            });
        }
    }
    Ok(slots)
}

fn render(path: &Path, input: Audio) -> Result<Value, String> {
    let Audio {
        plan,
        mut settings,
        request,
        backing,
        states,
        stems,
        semitones,
    } = input;
    let (request, count_in) = request.into_parts();
    settings.validate()?;
    plan.validate()?;
    request.format.validate()?;
    if stems && (request.normalize_rms_db.is_some() || count_in.is_some()) {
        return Err("Count-in and normalization apply to mixed audio only.".into());
    }
    let plan = transposed_plan(&Arc::new(plan), semitones);
    let format = request.format;
    let selected = |id: &str| request.tracks.iter().any(|t| t.id == id);
    let slots = plugin_slots(&plan, &settings, &states, selected)?;
    for track in &plan.tracks {
        if !selected(&track.id) {
            let mix = settings.mixes.entry(track.id.clone()).or_default();
            mix.mute = true;
            mix.solo = false;
        }
    }
    let service = if slots.is_empty() {
        None
    } else {
        Some(PluginService::new(plugin_paths()?, Box::new(|_| {})).map_err(|e| e.to_string())?)
    };
    let offline = service
        .as_ref()
        .map(|s| s.offline_inserts("mcp", &slots, format.sample_rate))
        .transpose()
        .map_err(|e| e.to_string())?;
    let warnings = offline
        .as_ref()
        .map(|o| o.warnings.clone())
        .unwrap_or_default();
    let audio = prepare_export_backing(
        &plan,
        &settings,
        backing.as_deref().map(decode).transpose()?,
        request.include_backing,
    )?;
    if !request.include_backing {
        settings.backing = None;
    }
    let resources = Arc::new(AudioResources::load_for_requests(
        Path::new("resources/audio"),
        &resource_requests(&plan, &settings),
    )?);
    let mut renderer = Renderer::new(
        plan.clone(),
        resources.clone(),
        settings.clone(),
        format.sample_rate,
    )?;
    if let Some((audio, map)) = audio {
        let source = settings.backing.ok_or("Missing backing settings.")?;
        renderer.install_processed_backing_shifted(
            audio,
            map,
            source.mix,
            source.processing.unwrap_or_default(),
            semitones,
        )?;
    }
    let normalize = request.normalize_rms_db;
    let mut render = AudioExportRender::new_with_plugins(renderer, &plan, request, offline)?;
    if let Some(count) = count_in {
        render = render.with_count_in(count)?;
    }
    let cancel = AtomicBool::new(false);
    let frames = render.total_frames();
    let total = frames * if !stems && normalize.is_some() { 2 } else { 1 };
    let report = std::env::var_os("TABPLAYER_MCP_PROGRESS").is_some();
    let mut last = 0;
    let progress = |written: u64| {
        let percent = written.saturating_mul(100) / total.max(1);
        if report && percent > last {
            eprintln!("progress {percent}");
            last = percent;
        }
    };
    if stems {
        stems::write_stems(
            path,
            &render.stem_spec(),
            |out| render.render_stems(out),
            &cancel,
            progress,
        )?;
    } else if let Some(level) = normalize {
        wav::write_normalized_wav_after(
            path,
            format,
            level,
            render.count_in_frames(),
            |out| render.render_mix(out),
            &cancel,
            progress,
        )?;
    } else {
        wav::write_wav(
            path,
            format,
            |out| render.render_mix(out),
            &cancel,
            progress,
        )?;
    }
    Ok(json!({"frames":frames,"warnings":warnings,"notices":resources.manifest.notices}))
}

fn libraries() -> (Arc<cabinet_ir::IrLibrary>, Arc<nam_library::CaptureLibrary>) {
    let data = data_dir().ok();
    let settings = data
        .as_ref()
        .and_then(|p| app_settings::read_settings(p).ok())
        .and_then(|s| s.soundbanks)
        .unwrap_or_default();
    gp8_soundbanks::configure(settings);
    let dir = data.unwrap_or_else(|| PathBuf::from("resources"));
    let ir = cabinet_ir::install(
        dir.join("cabinet-irs"),
        Some("resources/cabinet-irs".into()),
    );
    let nam = nam_library::install(dir.join("nam-captures"));
    (ir, nam)
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum PlayerRequest {
    Devices,
    Diagnostics,
    TestTone,
    Audition {
        track: usize,
        notes: Vec<AuditionNote>,
        duration_ms: u32,
    },
    SetMix {
        track: usize,
        gain: Option<f32>,
        pan: Option<f32>,
        mute: Option<bool>,
        solo: Option<bool>,
    },
    Status,
    Control {
        command: TransportCommand,
    },
    Load {
        plan: Box<PlaybackPlan>,
        settings: Box<DocumentSettings>,
        practice: PracticeSettings,
        backing: Option<String>,
        states: HashMap<String, String>,
    },
}

fn player() -> Result<(), String> {
    libraries();
    let audio = AudioService::new("resources/audio".into(), Arc::new(|_| {}));
    let mut plugins: Option<Arc<PluginService>> = None;
    let mut loaded: Option<(Vec<PlanTrack>, Box<DocumentSettings>, Vec<SlotRequest>)> = None;
    for line in io::stdin().lock().lines() {
        let line = line.map_err(|e| e.to_string())?;
        let response = (|| -> Result<Value, String> {
            match serde_json::from_str(&line).map_err(|e| e.to_string())? {
                PlayerRequest::Devices => return Ok(json!({"devices":audio.devices()?})),
                PlayerRequest::Diagnostics => {
                    return Ok(json!({"diagnostics":audio.diagnostics()?}));
                }
                PlayerRequest::TestTone => audio.test_tone()?,
                PlayerRequest::Audition {
                    track,
                    notes,
                    duration_ms,
                } => {
                    let (tracks, settings, _) = loaded.as_ref().ok_or("Load a score first.")?;
                    let part = tracks.get(track).ok_or("Choose an existing track.")?;
                    let request = AuditionRequest {
                        voice: settings.sounds.get(&part.id).cloned().unwrap_or_default(),
                        mix: settings.mixes.get(&part.id).cloned().unwrap_or_default(),
                        program: part.program,
                        percussion: part.percussion,
                        notes,
                        duration_ms,
                    };
                    let rate = audio.audition_rate().ok_or("No audio output is open.")?;
                    let clip = render_clip(Path::new("resources/audio"), &request, rate)?;
                    return Ok(json!({"played":audio.submit_audition(clip)}));
                }
                PlayerRequest::SetMix {
                    track,
                    gain,
                    pan,
                    mute,
                    solo,
                } => {
                    let (tracks, settings, slots) = loaded.as_mut().ok_or("Load a score first.")?;
                    let part = tracks.get(track).ok_or("Choose an existing track.")?;
                    let mut next = settings.clone();
                    let mix = next.mixes.entry(part.id.clone()).or_default();
                    mix.gain = gain.unwrap_or(mix.gain);
                    mix.pan = pan.unwrap_or(mix.pan);
                    mix.mute = mute.unwrap_or(mix.mute);
                    mix.solo = solo.unwrap_or(mix.solo);
                    let result = json!({"trackId":part.id,"mix":mix});
                    next.validate()?;
                    let plans = plugins
                        .as_ref()
                        .map(|p| p.ensure("mcp", audio.audition_rate(), slots))
                        .unwrap_or_default();
                    audio.set_mix_with_plugins(*next.clone(), 1, plans)?;
                    *settings = next;
                    return Ok(result);
                }
                PlayerRequest::Status => {}
                PlayerRequest::Control { command } => audio.command(command)?,
                PlayerRequest::Load {
                    plan,
                    settings,
                    practice,
                    backing,
                    states,
                } => {
                    settings.validate()?;
                    let slots = plugin_slots(&plan, &settings, &states, |_| true)?;
                    let tracks = plan.tracks.clone();
                    let bytes = backing.as_deref().map(decode).transpose()?;
                    audio.prepare_with_practice(*plan, *settings.clone(), bytes, practice)?;
                    if !slots.is_empty() {
                        let service = PluginService::new(plugin_paths()?, Box::new(|_| {}))
                            .map_err(|e| e.to_string())?;
                        let deadline =
                            std::time::Instant::now() + std::time::Duration::from_secs(30);
                        loop {
                            let plans = service.ensure("mcp", audio.audition_rate(), &slots);
                            if !plans
                                .iter()
                                .any(|(_, p)| matches!(p, Err(PluginStatus::Loading)))
                            {
                                audio.set_mix_with_plugins(*settings.clone(), 1, plans)?;
                                break;
                            }
                            if std::time::Instant::now() >= deadline {
                                return Err("Plug-in preparation timed out.".into());
                            }
                            std::thread::sleep(std::time::Duration::from_millis(50));
                        }
                        plugins = Some(service);
                    }
                    loaded = Some((tracks, settings, slots));
                }
            }
            Ok(
                json!({"status":audio.status(),"plugins":plugins.as_ref().map(|p|p.statuses("mcp"))}),
            )
        })();
        println!(
            "{}",
            response.unwrap_or_else(|error| json!({"error":error}))
        );
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum AnalysisRequest {
    Analyze {
        id: String,
        path: PathBuf,
        model: Option<PathBuf>,
    },
    Decode {
        id: String,
        params: DiDecodeParams,
    },
    Status,
    Clear,
}

fn analysis() -> Result<(), String> {
    let mut cached: Option<CachedDiAnalysis> = None;
    for line in io::stdin().lock().lines() {
        let line = line.map_err(|e| e.to_string())?;
        let response = (|| -> Result<Value, String> {
            match serde_json::from_str(&line).map_err(|e| e.to_string())? {
                AnalysisRequest::Analyze { id, path, model } => {
                    cached = Some(CachedDiAnalysis::from_file(&path, model.as_deref(), id)?);
                }
                AnalysisRequest::Decode { id, params } => {
                    let current = cached
                        .as_ref()
                        .filter(|a| a.summary().analysis_id == id)
                        .ok_or("Unknown or expired analysis ID. Analyze the recording again.")?;
                    return Ok(
                        json!({"analysis":current.summary(),"notes":current.decode(&params)}),
                    );
                }
                AnalysisRequest::Clear => cached = None,
                AnalysisRequest::Status => {}
            }
            Ok(json!({"analysis":cached.as_ref().map(CachedDiAnalysis::summary)}))
        })();
        println!(
            "{}",
            response.unwrap_or_else(|error| json!({"error":error}))
        );
    }
    Ok(())
}

fn run() -> Result<Value, String> {
    let job: Job = serde_json::from_reader(io::stdin().lock()).map_err(|e| e.to_string())?;
    match job {
        Job::Validate { project } => {
            project.validate()?;
            // Track identities contain JSON.stringify(edit). Preserve the desktop serializer's
            // field order even when the caller supplied keys in a different order.
            let mut tracks = Vec::new();
            for (index, edit) in project.edits.iter().enumerate() {
                if matches!(
                    edit,
                    EditCommand::AddTrack { .. }
                        | EditCommand::AddPitchedTrack { .. }
                        | EditCommand::AddPercussionTrack { .. }
                ) {
                    tracks.push((
                        index,
                        serde_json::to_string(edit).map_err(|e| e.to_string())?,
                    ));
                }
            }
            Ok(json!({"tracks":tracks}))
        }
        Job::AudioInfo { path } => {
            let audio = decode_audio(&fs::read(path).map_err(|e| e.to_string())?, None)?;
            Ok(
                json!({"durationMs":audio.frames.len() as f64 * 1000.0 / audio.sample_rate as f64, "sampleRate":audio.sample_rate}),
            )
        }
        Job::Waveform { backing, buckets } => {
            let audio = decode_audio(&decode(&backing)?, None)?;
            Ok(json!(reduce_waveform(&audio, buckets)?))
        }
        Job::ReadDrumMap { path } => Ok(json!(drum_map_file::read_file(&path)?)),
        Job::RenderDrumMap { name, map } => {
            map.validate()?;
            Ok(json!({"text":String::from_utf8(drum_map_file::render(Some(&map), &name)).unwrap()}))
        }
        Job::Tunings { entry } => Ok(json!(match entry {
            Some(value) => tuning_library::put_entry(&data_dir()?, value)?,
            None => tuning_library::read_library(&data_dir()?)?,
        })),
        Job::Styles { entry } => Ok(json!(match entry {
            Some(value) => style_library::put_entry(&data_dir()?, *value)?,
            None => style_library::read_library(&data_dir()?)?,
        })),
        Job::Harmony { entry } => Ok(json!(match entry {
            Some(value) => harmony_library::put_entry(&data_dir()?, *value)?,
            None => harmony_library::read_library(&data_dir()?)?,
        })),
        Job::RemoveEntry { library, id } => {
            let dir = data_dir()?;
            match library.as_str() {
                "tunings" => {
                    tuning_library::remove_entry(&dir, &id)?;
                }
                "styles" => {
                    style_library::remove_entry(&dir, &id)?;
                }
                "harmony" => {
                    harmony_library::remove_entry(&dir, &id)?;
                }
                "cabinetIrs" => libraries().0.remove(&id)?,
                "ampCaptures" => libraries().1.remove(&id)?,
                _ => return Err("Unknown library.".into()),
            }
            Ok(json!({"removed":id,"library":library}))
        }
        Job::Soundbanks { settings } => {
            let dir = data_dir()?;
            let saved = match settings {
                Some(value) => app_settings::put_soundbanks(&dir, value)?,
                None => app_settings::read_settings(&dir)?,
            };
            Ok(json!(gp8_soundbanks::configure(
                saved.soundbanks.unwrap_or_default()
            )))
        }
        Job::SoundStatus { ir, nam } => {
            let (cabinets, captures) = libraries();
            Ok(json!({"cabinetIrs":cabinets.status(&ir),"ampCaptures":captures.status(&nam)}))
        }
        Job::Pages {
            directory,
            format,
            pages,
            dpi,
        } => {
            let output = match format.as_str() {
                "pdf" => vec![pdf::convert_pages(&pages, &AtomicBool::new(false))?],
                "svg" => svg::convert_pages(&pages)?
                    .into_iter()
                    .map(String::into_bytes)
                    .collect(),
                "png" => png::render_pages(&pages, dpi)?,
                _ => return Err("Invalid page format.".into()),
            };
            for (i, bytes) in output.iter().enumerate() {
                fs::write(directory.join(i.to_string()), bytes).map_err(|e| e.to_string())?;
            }
            Ok(json!({"pages":pages.len()}))
        }
        Job::ImportSound { path, cabinet } => {
            data_dir()?;
            let (ir, nam) = libraries();
            if cabinet {
                Ok(json!({"cabinetIr":ir.import_path(&path).map_err(|e| e.to_string())?}))
            } else {
                Ok(json!({"ampCapture":nam.import_path(&path).map_err(|e| e.message)?}))
            }
        }
        Job::Plugin {
            class_id,
            percussion,
        } => {
            let paths = plugin_paths()?;
            let entry = PluginLibrary::open(&paths.library_dir)
                .map_err(|e| e.to_string())?
                .offered()
                .into_iter()
                .find(|p| p.class_id == class_id)
                .ok_or("Choose a plug-in from sound_library.")?;
            if entry.kind == SlotKind::Instrument && !percussion {
                return Err("Instrument plug-ins require a drum track.".into());
            }
            let service = PluginService::new(paths, Box::new(|_| {})).map_err(|e| e.to_string())?;
            let state = service.default_state(&entry.class_id)?;
            Ok(
                json!({"name":entry.name,"vendor":entry.vendor,"kind":plugin_kind(entry.kind),"state":STANDARD.encode(state)}),
            )
        }
        Job::Library | Job::Audio { .. } => {
            let (ir, nam) = libraries();
            if let Job::Audio { path, input } = job {
                return render(&path, *input);
            }
            let plugins = match plugin_paths() {
                Ok(paths) => PluginLibrary::open(paths.library_dir).map_err(|e| e.to_string())?.offered()
                    .into_iter().map(|p| json!({"classId":p.class_id,"name":p.name,"vendor":p.vendor,"kind":plugin_kind(p.kind)})).collect(),
                Err(_) => Vec::new(),
            };
            let mut voices = vec![json!({"id":"gm","name":"General MIDI"})];
            voices.extend(gp8_soundbanks::status().sets.into_iter().map(|set| {
                json!({"id":format!("gp8:{}",set.id),"name":set.name,"pickups":set.pickups,"percussion":set.is_percussion})
            }));
            Ok(
                json!({"voices":voices,"cabinetIrs":ir.list(),"ampCaptures":nam.list(),"plugins":plugins}),
            )
        }
    }
}

fn main() {
    if let Some(mode) = std::env::args().nth(1) {
        let result = match mode.as_str() {
            "player" => player(),
            "analysis" => analysis(),
            _ => Err("Unknown helper mode.".into()),
        };
        if let Err(e) = result {
            eprintln!("{e}");
            std::process::exit(1);
        }
        return;
    }
    match run() {
        Ok(value) => println!("{value}"),
        Err(error) => {
            eprintln!("{error}");
            std::process::exit(1);
        }
    }
}
