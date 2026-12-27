use tabplayer_lib::{
    edit_types::EditCommand,
    files::{read_project, write_project},
    project::{BaseDocument, Project, ProjectSession},
};

#[test]
fn new_guitar_pro_import_persists_its_loading_modes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("trills.tabplayer");
    let bytes = include_bytes!("../../src/interchange/fixtures/gp8-clipboard-boundary.gp");
    let imported = Project::from_file("trills.gp".into(), bytes);
    let mut wire = serde_json::to_value(&imported).unwrap();
    assert_eq!(wire["base"]["readGpTrillRates"], true);
    assert_eq!(wire["base"]["readGpBendHolds"], true);
    assert_eq!(wire["base"]["readGpPitchedNotes"], true);
    assert_eq!(
        serde_json::to_value(imported.view()).unwrap()["base"],
        wire["base"]
    );
    write_project(&path, &imported).unwrap();
    assert_eq!(read_project(&path).unwrap(), imported);

    let mut without_pitched_notes = wire.clone();
    without_pitched_notes["base"]
        .as_object_mut()
        .unwrap()
        .remove("readGpPitchedNotes");
    let previous: Project = serde_json::from_value(without_pitched_notes.clone()).unwrap();
    assert_eq!(
        serde_json::to_value(previous).unwrap(),
        without_pitched_notes
    );
    without_pitched_notes["base"]["readGpPitchedNotes"] = false.into();
    assert!(serde_json::from_value::<Project>(without_pitched_notes).is_err());

    let mut without_bend_holds = wire.clone();
    without_bend_holds["base"]
        .as_object_mut()
        .unwrap()
        .remove("readGpBendHolds");
    let previous: Project = serde_json::from_value(without_bend_holds.clone()).unwrap();
    assert_eq!(serde_json::to_value(previous).unwrap(), without_bend_holds);
    without_bend_holds["base"]["readGpBendHolds"] = false.into();
    assert!(serde_json::from_value::<Project>(without_bend_holds).is_err());

    wire["base"]
        .as_object_mut()
        .unwrap()
        .remove("readGpTrillRates");
    let old: Project = serde_json::from_value(wire.clone()).unwrap();
    assert_eq!(serde_json::to_value(&old).unwrap(), wire);
    wire["base"]["readGpTrillRates"] = false.into();
    assert!(serde_json::from_value::<Project>(wire).is_err());
    let legacy = Project::from_file("legacy.gp5".into(), b"legacy guitar pro");
    assert!(
        serde_json::to_value(legacy).unwrap()["base"]
            .get("readGpTrillRates")
            .is_none()
    );
}

#[test]
fn new_musicxml_imports_mark_how_they_were_read() {
    for bytes in [
        &b"<?xml version=\"1.0\"?><score-partwise/>"[..],
        b"\xEF\xBB\xBF\r\n<score-partwise/>",
        b"\xFF\xFE<\0s\0",
        b"PK\x03\x04META-INF/container.xml",
    ] {
        let wire = serde_json::to_value(Project::from_file("song.xml".into(), bytes)).unwrap();
        assert_eq!(wire["base"]["readMusicXmlMarks"], true);
        assert!(wire["base"].get("readGpTrillRates").is_none());
        // A project saved before the marker existed stays without it.
        let mut older = wire.clone();
        older["base"]
            .as_object_mut()
            .unwrap()
            .remove("readMusicXmlMarks");
        let previous: Project = serde_json::from_value(older.clone()).unwrap();
        assert_eq!(serde_json::to_value(previous).unwrap(), older);
    }
    let gp5 = Project::from_file("song.gp5".into(), b"\x18FICHIER GUITAR PRO v5.10");
    let wire = serde_json::to_value(gp5).unwrap();
    assert!(wire["base"].get("readMusicXmlMarks").is_none());
}

#[test]
fn a_native_file_round_trips_original_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("song.tabplayer");
    let mut project = Project::blank();
    project.base = BaseDocument::File {
        filename: "song.gp".into(),
        bytes_base64: "aGVsbG8=".into(),
        sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824".into(),
        read_gp_trill_rates: false,
        read_gp_bend_holds: false,
        read_gp_pitched_notes: false,
        read_music_xml_marks: false,
    };
    write_project(&path, &project).unwrap();
    assert_eq!(read_project(&path).unwrap(), project);
}

#[test]
fn invalid_project_does_not_replace_an_existing_save() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("song.tabplayer");
    write_project(&path, &Project::blank()).unwrap();
    let before = std::fs::read(&path).unwrap();
    let mut invalid = Project::blank();
    invalid.engine_version = "different".into();
    assert!(write_project(&path, &invalid).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), before);
}

#[test]
fn rejects_corruption_unknown_commands_and_future_schema() {
    for bad in [
        serde_json::json!({"schemaVersion": 4}),
        serde_json::json!({"engineVersion": "future"}),
        serde_json::json!({"edits": [{"type": "runCode", "code": "hello"}]}),
        serde_json::json!({"base": {"kind":"file", "filename":"x.gp", "bytesBase64":"aGVsbG8=", "sha256":"wrong"}}),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bad.tabplayer");
        let mut value = serde_json::to_value(Project::blank()).unwrap();
        for (key, val) in bad.as_object().unwrap() {
            value[key] = val.clone();
        }
        std::fs::write(&path, serde_json::to_vec(&value).unwrap()).unwrap();
        assert!(read_project(&path).is_err(), "accepted {bad}");
    }
}

#[test]
fn unavailable_destination_returns_an_error() {
    let dir = tempfile::tempdir().unwrap();
    assert!(
        write_project(
            &dir.path().join("missing/song.tabplayer"),
            &Project::blank()
        )
        .is_err()
    );
}

#[cfg(windows)]
#[test]
fn a_sharing_lock_preserves_the_previous_file_when_commit_fails() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("song.tabplayer");
    write_project(&path, &Project::blank()).unwrap();
    let before = std::fs::read(&path).unwrap();
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&path)
        .unwrap();
    let mut changed = Project::blank();
    changed.base = BaseDocument::Blank {
        title: "Changed".into(),
        artist: "".into(),
        tempo: 120.0,
        tuning: vec![64],
        measure_count: 1,
    };
    assert!(write_project(&path, &changed).is_err());
    drop(lock);
    assert_eq!(std::fs::read(&path).unwrap(), before);
}

fn file_project() -> Project {
    let mut project = Project::blank();
    project.base = BaseDocument::File {
        filename: "song.gp".into(),
        bytes_base64: "aGVsbG8=".into(),
        sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824".into(),
        read_gp_trill_rates: false,
        read_gp_bend_holds: false,
        read_gp_pitched_notes: false,
        read_music_xml_marks: false,
    };
    project
}

#[test]
fn the_partial_capo_marker_is_written_only_once_set_and_survives_save_and_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("song.tabplayer");
    // A project without the marker serializes with no trace of it.
    let plain = file_project();
    assert!(
        !serde_json::to_string(&plain)
            .unwrap()
            .contains("partialCapo")
    );
    assert!(
        !serde_json::to_string(&plain.view())
            .unwrap()
            .contains("partialCapo")
    );
    assert!(
        !serde_json::to_string(&Project::blank())
            .unwrap()
            .contains("partialCapo")
    );
    // An older save without the field reads as unmarked.
    assert!(
        !serde_json::from_str::<Project>(&serde_json::to_string(&plain).unwrap())
            .unwrap()
            .partial_capo
    );

    let mut session = ProjectSession::new(plain, None).unwrap();
    assert!(session.mark_partial_capo().unwrap());
    assert!(!session.mark_partial_capo().unwrap());
    // Marking is not an edit and not an unsaved change.
    let snapshot = session.snapshot();
    assert!(snapshot.project.partial_capo && !snapshot.dirty && !snapshot.can_undo);
    let stored = session.stored_project();
    assert!(stored.partial_capo);
    assert!(
        serde_json::to_string(&stored)
            .unwrap()
            .contains("\"partialCapo\":true")
    );
    write_project(&path, &stored).unwrap();
    assert!(read_project(&path).unwrap().partial_capo);
    // Recovery keeps it.
    let restored = ProjectSession::from_checkpoint(session.checkpoint()).unwrap();
    assert!(restored.snapshot().project.partial_capo);
}

#[test]
fn the_marker_must_be_true_when_present() {
    let mut value = serde_json::to_value(file_project()).unwrap();
    value["partialCapo"] = serde_json::json!(true);
    assert!(
        serde_json::from_value::<Project>(value.clone())
            .unwrap()
            .partial_capo
    );
    value["partialCapo"] = serde_json::json!("yes");
    assert!(serde_json::from_value::<Project>(value).is_err());
}

fn edit() -> EditCommand {
    serde_json::from_value(serde_json::json!({"type":"appendMeasure"})).unwrap()
}

#[test]
fn the_marker_is_refused_wherever_the_project_has_history_or_no_file_base() {
    // A score that is not read from a file never holds the marker.
    let mut blank = ProjectSession::new(Project::blank(), None).unwrap();
    assert!(blank.mark_partial_capo().is_err());
    let mut invalid = Project::blank();
    invalid.partial_capo = true;
    assert!(invalid.validate().is_err());
    assert!(ProjectSession::new(invalid, None).is_err());
    let mut value = serde_json::to_value(Project::blank()).unwrap();
    value["partialCapo"] = serde_json::json!(false);
    assert!(serde_json::from_value::<Project>(value).is_err());

    // Applied edits, a redo tail, baseline edits and a saved edit list each refuse it.
    let mut edited = ProjectSession::new(file_project(), None).unwrap();
    edited.apply_edit(edit()).unwrap();
    assert!(edited.mark_partial_capo().is_err());
    edited.undo().unwrap();
    assert!(
        edited.mark_partial_capo().is_err(),
        "a redo tail is history"
    );
    let mut baseline = file_project();
    baseline.baseline_edits.push(edit());
    assert!(
        ProjectSession::new(baseline, None)
            .unwrap()
            .mark_partial_capo()
            .is_err()
    );
    let mut saved = file_project();
    saved.edits.push(edit());
    let mut session = ProjectSession::new(saved, None).unwrap();
    session.undo().unwrap();
    assert!(session.mark_partial_capo().is_err());
    assert!(!session.snapshot().project.partial_capo);

    // A clean file project takes it, once, and it stays through a later edit.
    let mut clean = ProjectSession::new(file_project(), None).unwrap();
    assert!(clean.mark_partial_capo().unwrap());
    assert!(!clean.mark_partial_capo().unwrap());
    clean.apply_edit(edit()).unwrap();
    assert!(clean.mark_partial_capo().is_ok_and(|changed| !changed));
    assert!(clean.snapshot().project.partial_capo);
}

#[test]
fn discarding_after_an_undo_never_pairs_the_saved_edits_with_a_marker() {
    // A project saved with one edit, opened, the edit undone, then edited again: the marker must not appear.
    let mut saved = file_project();
    saved.edits.push(edit());
    let mut session = ProjectSession::new(saved, None).unwrap();
    session.undo().unwrap();
    assert!(session.mark_partial_capo().is_err());
    session.apply_edit(edit()).unwrap();
    // Quitting with Discard keeps the saved state: its edit list, and no marker.
    let kept = session.saved_checkpoint().unwrap();
    assert_eq!(kept.project.edits.len(), 1);
    assert!(!kept.project.partial_capo);
    // And with the marker set on a clean project first, the saved state of that project holds it with an empty list.
    let mut clean = ProjectSession::new(file_project(), None).unwrap();
    clean.mark_partial_capo().unwrap();
    clean.apply_edit(edit()).unwrap();
    let kept = clean.saved_checkpoint().unwrap();
    assert!(kept.project.edits.is_empty() && kept.project.partial_capo);
}

#[test]
fn compact_committed_history_strips_default_alphatab_fields_and_hollows_deleted_imports() {
    use tabplayer_lib::edit_types::{ClipboardKind, ClipboardMode, MusicClip};
    let mut session = ProjectSession::new(Project::blank(), None).unwrap();
    let verbose_score_json = r#"{"album":"","artist":"","masterbars":[{"start":0,"timesignaturenumerator":4,"timesignaturedenominator":4,"isdoublebar":false,"tempoautomations":[]}],"tracks":[{"name":"Guitar DI","color":-3670016,"playbackinfo":{"volume":15,"balance":8,"port":1,"program":29,"bank":0,"primarychannel":0,"secondarychannel":1,"ismute":false,"issolo":false},"staves":[{"capo":0,"showtablature":true,"showstandardnotation":true,"bars":[{"id":10,"clef":1,"clefottava":2,"voices":[{"id":20,"isempty":false,"beats":[{"id":30,"duration":16,"isempty":false,"displaystart":0,"playbackstart":0,"displayduration":240,"playbackduration":240,"automations":[],"notes":[{"id":40,"fret":5,"string":2,"dynamics":5,"bendtype":0,"islefthandtapped":false,"ispalmmute":true}]}]}]}]}]}]}"#.to_string();

    let make_clip = || MusicClip {
        format: "TabPlayerClip".into(),
        version: 1,
        engine_version: "1.8.4".into(),
        mode: ClipboardMode::SingleTrack,
        kind: ClipboardKind::Bars,
        score_json: verbose_score_json.clone(),
        links: vec![],
        harmony: None,
        held: None,
        exits: None,
        gp_sounds: None,
        scale_diagrams: None,
    };

    // Edit 0: import track 1 (which will be removed in Edit 1)
    session
        .apply_edit(EditCommand::ImportTracks {
            clip: make_clip(),
            target_track: None,
        })
        .unwrap();
    // Edit 1: remove track 1 (the imported track from Edit 0)
    session
        .apply_edit(EditCommand::RemoveTrack { track: 1 })
        .unwrap();
    // Edit 2: import track 1 (surviving active track)
    session
        .apply_edit(EditCommand::ImportTracks {
            clip: make_clip(),
            target_track: None,
        })
        .unwrap();

    session.compact_committed_history();
    let stored = session.stored_project();
    let EditCommand::ImportTracks {
        clip: dead_clip, ..
    } = &stored.edits[0]
    else {
        panic!("expected ImportTracks at 0");
    };
    let EditCommand::ImportTracks {
        clip: live_clip, ..
    } = &stored.edits[2]
    else {
        panic!("expected ImportTracks at 2");
    };
    // Dead clip has its note payload hollowed out
    assert!(!dead_clip.score_json.contains("\"ispalmmute\""));
    assert!(dead_clip.score_json.contains("\"isempty\":true"));
    // Live clip keeps its notes and non-default properties (fret, string, ispalmmute, dynamics) while stripping defaults
    assert!(live_clip.score_json.len() < verbose_score_json.len());
    assert!(live_clip.score_json.contains("\"ispalmmute\":true"));
    assert!(live_clip.score_json.contains("\"fret\":5"));
    assert!(!live_clip.score_json.contains("\"displaystart\""));
    assert!(!live_clip.score_json.contains("\"islefthandtapped\""));
}
