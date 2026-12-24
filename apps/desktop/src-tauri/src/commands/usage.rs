use crate::db::Database;
use crate::usage::{
    export_usage_report, get_usage_breakdown, get_usage_overview, get_usage_preferences,
    list_usage_logs, recalculate_usage_cost, set_usage_preferences, LogCursor,
    RecalculateCostResult, UsageBreakdownRow, UsageLogsPage, UsageOverview, UsagePreferences,
    UsageQuery,
};
use std::path::PathBuf;
use tauri::State;

#[tauri::command]
pub fn usage_get_overview(
    db: State<'_, Database>,
    query: Option<UsageQuery>,
) -> Result<UsageOverview, String> {
    get_usage_overview(&db, &query.unwrap_or_default())
}

#[tauri::command]
pub fn usage_get_breakdown(
    db: State<'_, Database>,
    query: Option<UsageQuery>,
    group_by: Option<String>,
) -> Result<Vec<UsageBreakdownRow>, String> {
    get_usage_breakdown(
        &db,
        &query.unwrap_or_default(),
        group_by.as_deref().unwrap_or("model"),
    )
}

#[tauri::command]
pub fn usage_list_logs(
    db: State<'_, Database>,
    query: Option<UsageQuery>,
    cursor: Option<LogCursor>,
    limit: Option<usize>,
) -> Result<UsageLogsPage, String> {
    list_usage_logs(
        &db,
        &query.unwrap_or_default(),
        cursor,
        limit.unwrap_or(100),
    )
}

#[tauri::command]
pub async fn usage_recalculate_cost(
    db: State<'_, Database>,
    provider_id: Option<String>,
    model_id: Option<String>,
) -> Result<RecalculateCostResult, String> {
    recalculate_usage_cost(&db, provider_id.as_deref(), model_id.as_deref())
}

#[tauri::command]
pub fn usage_get_preferences(db: State<'_, Database>) -> UsagePreferences {
    get_usage_preferences(&db)
}

#[tauri::command]
pub fn usage_set_preferences(
    db: State<'_, Database>,
    preferences: UsagePreferences,
) -> Result<UsagePreferences, String> {
    set_usage_preferences(&db, &preferences)
}

#[tauri::command]
pub fn usage_export_report(
    db: State<'_, Database>,
    query: Option<UsageQuery>,
    format: String,
    output_path: String,
) -> Result<usize, String> {
    export_usage_report(
        &db,
        &query.unwrap_or_default(),
        &format,
        &PathBuf::from(output_path),
    )
}
