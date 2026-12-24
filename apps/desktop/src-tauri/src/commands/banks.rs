use crate::banks::{
    create_empty_bank, delete_bank, delete_question, export_bank_json, export_import_template,
    list_banks, query_questions, toggle_bank_enabled, update_bank_meta, upsert_question,
    BankService, BankSummary, ImportPreviewResponse, QuestionPageResult, QuestionQueryFilter,
    QuizLensImportSummary, UpsertQuestionPayload,
};
use crate::db::Database;
use crate::matcher::{MatchOptions, MatchResult, PageQuestion};
use tauri::State;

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
    db: State<'_, Database>,
    svc: State<'_, BankService>,
    draft_id: String,
    custom_name: Option<String>,
    description: Option<String>,
) -> Result<BankSummary, String> {
    svc.commit_import(&db, &draft_id, custom_name, description)
}

#[tauri::command]
pub fn bank_discard_draft(svc: State<'_, BankService>, draft_id: String) {
    svc.discard_draft(&draft_id);
}

#[tauri::command]
pub fn bank_import_quizlens_db(
    db: State<'_, Database>,
    svc: State<'_, BankService>,
    db_path: String,
) -> Result<QuizLensImportSummary, String> {
    svc.import_quizlens_db(&db, &db_path)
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
    db: State<'_, Database>,
    svc: State<'_, BankService>,
    id: String,
    enabled: bool,
) -> Result<(), String> {
    toggle_bank_enabled(&db, &svc, &id, enabled)
}

#[tauri::command]
pub fn bank_update_meta(
    db: State<'_, Database>,
    svc: State<'_, BankService>,
    id: String,
    name: String,
    description: String,
    priority: i32,
) -> Result<(), String> {
    update_bank_meta(&db, &svc, &id, &name, &description, priority)
}

#[tauri::command]
pub fn bank_delete(
    db: State<'_, Database>,
    svc: State<'_, BankService>,
    id: String,
) -> Result<(), String> {
    delete_bank(&db, &svc, &id)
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
    db: State<'_, Database>,
    svc: State<'_, BankService>,
    payload: UpsertQuestionPayload,
) -> Result<i64, String> {
    upsert_question(&db, &svc, &payload)
}

#[tauri::command]
pub fn bank_delete_question(
    db: State<'_, Database>,
    svc: State<'_, BankService>,
    question_id: i64,
) -> Result<(), String> {
    delete_question(&db, &svc, question_id)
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
