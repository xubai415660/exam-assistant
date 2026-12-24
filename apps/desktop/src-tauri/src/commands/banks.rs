use crate::banks::{
    create_empty_bank, delete_bank, delete_question, export_bank_json, export_import_template,
    list_banks, query_questions, toggle_bank_enabled, update_bank_meta, upsert_question,
    BankService, BankSummary, ImportPreviewResponse, QuestionPageResult, QuestionQueryFilter,
    QuizLensImportSummary, UpsertQuestionPayload,
};
use crate::bridge::BridgeService;
use crate::db::Database;
use crate::matcher::{MatchOptions, MatchResult, PageQuestion};
use tauri::{AppHandle, State};

#[tauri::command]
pub fn bank_list(db: State<'_, Database>) -> Result<Vec<BankSummary>, String> {
    list_banks(&db)
}

#[tauri::command]
pub fn bank_preview_import(
    db: State<'_, Database>,
    svc: State<'_, BankService>,
    file_path: String,
) -> Result<ImportPreviewResponse, String> {
    svc.preview_import(&db, &file_path)
}

#[tauri::command]
pub fn bank_commit_import(
    app: AppHandle,
    db: State<'_, Database>,
    svc: State<'_, BankService>,
    bridge: State<'_, BridgeService>,
    draft_id: String,
    custom_name: Option<String>,
    description: Option<String>,
) -> Result<BankSummary, String> {
    let res = svc.commit_import(&db, &draft_id, custom_name, description)?;
    bridge.notify_bank_updated(&db, Some(&app));
    Ok(res)
}

#[tauri::command]
pub fn bank_discard_draft(svc: State<'_, BankService>, draft_id: String) {
    svc.discard_draft(&draft_id);
}

#[tauri::command]
pub fn bank_import_quizlens_db(
    app: AppHandle,
    db: State<'_, Database>,
    svc: State<'_, BankService>,
    bridge: State<'_, BridgeService>,
    db_path: String,
) -> Result<QuizLensImportSummary, String> {
    let res = svc.import_quizlens_db(&db, &db_path)?;
    bridge.notify_bank_updated(&db, Some(&app));
    Ok(res)
}

#[tauri::command]
pub fn bank_create_empty(
    db: State<'_, Database>,
    name: String,
    description: Option<String>,
) -> Result<BankSummary, String> {
    create_empty_bank(&db, &name, description.as_deref().unwrap_or(""))
}

#[tauri::command]
pub fn bank_toggle_enabled(
    app: AppHandle,
    db: State<'_, Database>,
    svc: State<'_, BankService>,
    bridge: State<'_, BridgeService>,
    id: String,
    enabled: bool,
) -> Result<(), String> {
    toggle_bank_enabled(&db, &svc, &id, enabled)?;
    bridge.notify_bank_updated(&db, Some(&app));
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn bank_update_meta(
    app: AppHandle,
    db: State<'_, Database>,
    svc: State<'_, BankService>,
    bridge: State<'_, BridgeService>,
    id: String,
    name: String,
    description: String,
    priority: i32,
) -> Result<(), String> {
    update_bank_meta(&db, &svc, &id, &name, &description, priority)?;
    bridge.notify_bank_updated(&db, Some(&app));
    Ok(())
}

#[tauri::command]
pub fn bank_delete(
    app: AppHandle,
    db: State<'_, Database>,
    svc: State<'_, BankService>,
    bridge: State<'_, BridgeService>,
    id: String,
) -> Result<(), String> {
    delete_bank(&db, &svc, &id)?;
    bridge.notify_bank_updated(&db, Some(&app));
    Ok(())
}

#[tauri::command]
pub fn bank_query_questions(
    db: State<'_, Database>,
    filter: QuestionQueryFilter,
) -> Result<QuestionPageResult, String> {
    query_questions(&db, &filter)
}

#[tauri::command]
pub fn bank_upsert_question(
    app: AppHandle,
    db: State<'_, Database>,
    svc: State<'_, BankService>,
    bridge: State<'_, BridgeService>,
    payload: UpsertQuestionPayload,
) -> Result<i64, String> {
    let qid = upsert_question(&db, &svc, &payload)?;
    bridge.notify_bank_updated(&db, Some(&app));
    Ok(qid)
}

#[tauri::command]
pub fn bank_delete_question(
    app: AppHandle,
    db: State<'_, Database>,
    svc: State<'_, BankService>,
    bridge: State<'_, BridgeService>,
    question_id: i64,
) -> Result<(), String> {
    delete_question(&db, &svc, question_id)?;
    bridge.notify_bank_updated(&db, Some(&app));
    Ok(())
}

#[tauri::command]
pub fn bank_export_json(
    db: State<'_, Database>,
    bank_id: String,
    output_path: String,
) -> Result<usize, String> {
    export_bank_json(&db, &bank_id, &output_path)
}

#[tauri::command]
pub fn bank_export_template(output_path: String) -> Result<(), String> {
    export_import_template(&output_path)
}

#[tauri::command]
pub fn bank_match_live(
    db: State<'_, Database>,
    svc: State<'_, BankService>,
    page_question: PageQuestion,
    options: Option<MatchOptions>,
) -> Result<MatchResult, String> {
    svc.match_live(&db, &page_question, &options.unwrap_or_default())
}
