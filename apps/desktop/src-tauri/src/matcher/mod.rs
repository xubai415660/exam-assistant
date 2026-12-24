use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use unicode_normalization::UnicodeNormalization;

pub const LETTERS: [&str; 6] = ["A", "B", "C", "D", "E", "F"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BankQuestion {
    #[serde(default)]
    pub id: Option<i64>,
    #[serde(default)]
    pub number: String,
    #[serde(rename = "type")]
    pub qtype: String,
    pub prompt: String,
    #[serde(default)]
    pub options: Vec<String>,
    pub answer: String,
    #[serde(default)]
    pub judge_value: Option<String>,
    #[serde(default)]
    pub explanation: String,
    #[serde(default)]
    pub category: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionBankInput {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_priority")]
    pub priority: i32,
    pub questions: Vec<BankQuestion>,
}

fn default_true() -> bool {
    true
}

fn default_priority() -> i32 {
    100
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageOption {
    #[serde(default)]
    pub letter: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageQuestion {
    #[serde(default)]
    pub page_number: Option<i32>,
    #[serde(rename = "type", default)]
    pub qtype: Option<String>,
    pub stem: String,
    #[serde(default)]
    pub options: Vec<PageOption>,
    #[serde(default)]
    pub complete: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchOptions {
    #[serde(default)]
    pub ocr_tolerance: bool,
    #[serde(default)]
    pub resolve_conflict_by_priority: bool,
}

#[derive(Debug, Clone)]
pub struct NormalizedOption {
    pub letter: String,
    pub raw: String,
    pub norm: String,
    pub core: String,
}

#[derive(Debug, Clone)]
pub struct IndexedBankEntry {
    pub bank_id: String,
    pub bank_name: String,
    pub priority: i32,
    pub question: BankQuestion,
    pub qtype: String,
    pub stem_norm: String,
    pub stem_core: String,
    pub non_empty_options: Vec<NormalizedOption>,
    pub judge_verdict: Option<String>,
}

#[derive(Debug, Default)]
pub struct QuestionBankIndex {
    pub items: Vec<IndexedBankEntry>,
    pub by_stem: HashMap<String, Vec<usize>>,
    pub by_core: HashMap<String, Vec<usize>>,
}

impl QuestionBankIndex {
    pub fn total(&self) -> usize {
        self.items.len()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MappedOptionDetail {
    pub page_letter: String,
    pub bank_letter: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MappedAnswer {
    pub canonical_key: String,
    pub letters: String,
    pub answer_display: String,
    pub multi_token: String,
    pub single_answer_only: String,
    pub qa_answer: String,
    pub reordered: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mapped_options: Vec<MappedOptionDetail>,
    pub fuzzy_score: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictCandidate {
    pub bank_name: String,
    pub answer: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchResult {
    pub status: String, // "hit" | "miss" | "uncertain" | "conflict"
    pub reason: Option<String>,
    pub page_number: Option<i32>,
    #[serde(rename = "type")]
    pub qtype: Option<String>,
    pub bank_id: Option<String>,
    pub bank_name: Option<String>,
    pub bank_names: Vec<String>,
    pub bank_question: Option<BankQuestion>,
    pub mapped: Option<MappedAnswer>,
    pub candidates: Vec<ConflictCandidate>,
}

struct RegexBank {
    true_verdict: Regex,
    false_verdict: Regex,
    negation: Regex,
    number: Regex,
    leading_type: Regex,
    decimal_start: Regex,
    leading_num: Regex,
    leading_score: Regex,
    trailing_score: Regex,
    leading_opt_upper_punct: Regex,
    leading_opt_lower_punct: Regex,
    leading_opt_upper_space: Regex,
    empty_slot: Regex,
    trailing_stem_punct: Regex,
    trailing_opt_punct: Regex,
    multi_space: Regex,
    core_decor: Regex,
    judge_prefix: Regex,
    judge_punct: Regex,
}

fn regexes() -> &'static RegexBank {
    static RE: OnceLock<RegexBank> = OnceLock::new();
    RE.get_or_init(|| RegexBank {
        true_verdict: Regex::new(r"(?i)^(?:正确|对|是的?|真|符合|成立|可以|正确选项|√|✓|✔|true|t|yes|y|right)$").unwrap(),
        false_verdict: Regex::new(r"(?i)^(?:错误|错|不对|不正确|否|假|不符合|不成立|不可以|×|✕|✖|✗|false|f|no|n|wrong)$").unwrap(),
        negation: Regex::new(r"(?:不正确|不属于|不符合|不成立|不可以|不能|不是|没有|除外|错误|错误的是|无关|禁止|严禁|不|非|无|未|否|错)").unwrap(),
        number: Regex::new(r"\d+(?:\.\d+)?").unwrap(),
        leading_type: Regex::new(r"^(?:[\[【(（]\s*)?(?:单项选择题|多项选择题|单选题|多选题|判断题|是非题|单选|多选|判断)(?:\s*[\]】)）]|\s*[:：、.．]|\s+)").unwrap(),
        decimal_start: Regex::new(r"^\d+\.\d+").unwrap(),
        leading_num: Regex::new(r"^(?:第\s*\d{1,3}\s*(?:/\s*\d{1,3})?\s*题\s*[.、．:：)）\s]*|\d{1,3}\s*/\s*\d{1,3}\s*(?:题)?\s*[.、．:：)）\s]*|\d{1,3}\s*[.、．:：)）]\s*)").unwrap(),
        leading_score: Regex::new(r"^[(\[【（]\s*\d+(?:\.\d+)?\s*分\s*[)\]】）]\s*").unwrap(),
        trailing_score: Regex::new(r"(?:\s*[(\[【（]\s*\d+(?:\.\d+)?\s*分\s*[)\]】）])+$").unwrap(),
        leading_opt_upper_punct: Regex::new(r"^[A-F]\s*[.、．:：)）]\s*").unwrap(),
        leading_opt_lower_punct: Regex::new(r"^[a-f]\s*(?:[、．:：)）]\s*|\.\s+)").unwrap(),
        leading_opt_upper_space: Regex::new(r"^[A-F]\s+").unwrap(),
        empty_slot: Regex::new(r"(\(\s*\)|_{2,})").unwrap(),
        trailing_stem_punct: Regex::new(r"(?:\s*\(\)\s*|[.,;:?!、。，；：？！]+)$").unwrap(),
        trailing_opt_punct: Regex::new(r"[.,;:?!。，；：？！]+$").unwrap(),
        multi_space: Regex::new(r"\s+").unwrap(),
        core_decor: Regex::new(r#"[，,、;；:：?？!！"'`《》【】\[\]()（）·•—–]"#).unwrap(),
        judge_prefix: Regex::new(r"^[A-Fa-f]\s*(?:[.、．:：)）]\s*|\s+)").unwrap(),
        judge_punct: Regex::new(r"[.,;:?!。，；：？！()（）\[\]【】\s]+").unwrap(),
    })
}

fn nfkc(raw: &str) -> String {
    raw.nfkc().collect()
}

pub fn normalize_question_type(raw: &str) -> String {
    let clean: String = nfkc(raw).chars().filter(|c| !c.is_whitespace()).collect();
    match clean.as_str() {
        "单项选择题" | "单选题" | "单选" => "单选题".to_string(),
        "多项选择题" | "多选题" | "多选" => "多选题".to_string(),
        "判断题" | "是非题" | "判断" => "判断题".to_string(),
        "填空题" | "简答题" => clean,
        _ => String::new(),
    }
}

pub fn strip_leading_question_meta(text: &str) -> String {
    let re = regexes();
    let mut s = nfkc(text).trim().to_string();
    for _ in 0..5 {
        let prev = s.clone();
        s = re.leading_type.replace(&s, "").trim().to_string();
        if !re.decimal_start.is_match(&s) {
            s = re.leading_num.replace(&s, "").trim().to_string();
        }
        s = re.leading_score.replace(&s, "").trim().to_string();
        if s == prev {
            break;
        }
    }
    re.trailing_score.replace(&s, "").trim().to_string()
}

pub fn strip_leading_option_label(text: &str) -> String {
    let re = regexes();
    let owned = nfkc(text);
    let s = owned.trim();
    if s.is_empty() {
        return String::new();
    }
    if let Some(m) = re.leading_opt_upper_punct.find(s) {
        let rest = s[m.end()..].trim();
        if !rest.is_empty() {
            return rest.to_string();
        }
    }
    if let Some(m) = re.leading_opt_lower_punct.find(s) {
        let rest = s[m.end()..].trim();
        if !rest.is_empty() {
            return rest.to_string();
        }
    }
    if let Some(m) = re.leading_opt_upper_space.find(s) {
        let rest = s[m.end()..].trim();
        if let Some(first_ch) = rest.chars().next() {
            if is_cjk(first_ch)
                || first_ch.is_ascii_digit()
                || matches!(first_ch, '(' | '（' | '[' | '【' | '+' | '×' | '√' | '✓')
            {
                return rest.to_string();
            }
        }
    }
    s.to_string()
}

fn is_cjk(c: char) -> bool {
    ('\u{4e00}'..='\u{9fff}').contains(&c)
}

fn collapse_cjk_spaces(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len());
    for i in 0..chars.len() {
        let c = chars[i];
        if c == ' ' {
            let prev_cjk = i > 0 && is_cjk(chars[i - 1]);
            let next_cjk = i + 1 < chars.len() && is_cjk(chars[i + 1]);
            if prev_cjk || next_cjk {
                continue;
            }
        }
        out.push(c);
    }
    out
}

pub fn normalize_match_text(raw: &str, is_stem: bool) -> String {
    let re = regexes();
    let cleaned: String = raw
        .chars()
        .filter(|&c| !matches!(c, '\u{200B}'..='\u{200D}' | '\u{FEFF}'))
        .collect();
    let mut s = nfkc(&cleaned.replace("\r\n", "\n").replace('\r', "\n"))
        .trim()
        .to_string();
    if s.is_empty() {
        return String::new();
    }
    if is_stem {
        s = strip_leading_question_meta(&s);
    }
    s = s
        .replace(['“', '”', '「', '」', '『', '』'], "\"")
        .replace(['‘', '’'], "'")
        .replace('。', ".");
    s = re.empty_slot.replace_all(&s, "()").into_owned();

    if is_stem {
        loop {
            let next = re.trailing_stem_punct.replace(&s, "").trim().to_string();
            if next == s {
                break;
            }
            s = next;
        }
    } else {
        s = re.trailing_opt_punct.replace(&s, "").trim().to_string();
    }

    s = re.multi_space.replace_all(&s, " ").into_owned();
    s = collapse_cjk_spaces(&s);
    s.to_lowercase().trim().to_string()
}

/// 剥离装饰性标点，严格保留数字、字母、汉字、否定词及路径/小数点（例如 3.14 / ../ / a.b）
pub fn build_core_key(normalized_text: &str) -> String {
    if normalized_text.is_empty() {
        return String::new();
    }
    let re = regexes();
    let stripped = re.core_decor.replace_all(normalized_text, "");
    let chars: Vec<char> = stripped.chars().collect();
    let mut out = String::with_capacity(stripped.len());
    let is_code_char = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '/' | '\\');

    for (i, &c) in chars.iter().enumerate() {
        if c == '.' {
            let prev_ok = i > 0 && is_code_char(chars[i - 1]);
            let next_ok = i + 1 < chars.len() && is_code_char(chars[i + 1]);
            if !prev_ok && !next_ok {
                continue;
            }
        }
        out.push(c);
    }
    re.multi_space.replace_all(&out, " ").trim().to_string()
}

pub fn parse_judge_verdict(raw: &str) -> Option<String> {
    let re = regexes();
    let cleaned: String = nfkc(raw)
        .chars()
        .filter(|&c| !matches!(c, '\u{200B}'..='\u{200D}' | '\u{FEFF}'))
        .collect();
    let no_prefix = re.judge_prefix.replace(cleaned.trim(), "");
    let clean = re.judge_punct.replace_all(&no_prefix, "").trim().to_string();
    if clean.is_empty() {
        return None;
    }
    if re.false_verdict.is_match(&clean) {
        return Some("false".to_string());
    }
    if re.true_verdict.is_match(&clean) {
        return Some("true".to_string());
    }
    None
}

pub fn resolve_bank_judge_verdict(q: &BankQuestion) -> Option<String> {
    if q.qtype != "判断题" {
        return None;
    }
    if let Some(jv) = &q.judge_value {
        if jv == "true" || jv == "false" {
            return Some(jv.clone());
        }
    }
    if let Some(v) = parse_judge_verdict(&q.answer) {
        return Some(v);
    }
    let ans = nfkc(&q.answer).trim().to_uppercase();
    if let Some(idx) = LETTERS.iter().position(|&l| l == ans) {
        if let Some(opt) = q.options.get(idx) {
            if !opt.trim().is_empty() {
                return parse_judge_verdict(opt);
            }
        }
    }
    None
}

pub fn text_similarity(a: &str, b: &str) -> f64 {
    if a == b {
        return 1.0;
    }
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    let alen = ac.len();
    let blen = bc.len();
    if alen == 0 || blen == 0 {
        return 0.0;
    }
    let max_len = alen.max(blen);
    if (alen.abs_diff(blen) as f64) / (max_len as f64) > 0.2 {
        return 0.0;
    }
    let mut prev: Vec<usize> = (0..=blen).collect();
    let mut curr = vec![0usize; blen + 1];
    for i in 1..=alen {
        curr[0] = i;
        for j in 1..=blen {
            let cost = usize::from(ac[i - 1] != bc[j - 1]);
            curr[j] = (prev[j] + 1).min(curr[j - 1] + 1).min(prev[j - 1] + cost);
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    1.0 - (prev[blen] as f64) / (max_len as f64)
}

pub fn preserves_numbers_and_negations(a: &str, b: &str) -> bool {
    let re = regexes();
    let nums_a: Vec<&str> = re.number.find_iter(a).map(|m| m.as_str()).collect();
    let nums_b: Vec<&str> = re.number.find_iter(b).map(|m| m.as_str()).collect();
    if nums_a != nums_b {
        return false;
    }
    let neg_a: Vec<&str> = re.negation.find_iter(a).map(|m| m.as_str()).collect();
    let neg_b: Vec<&str> = re.negation.find_iter(b).map(|m| m.as_str()).collect();
    neg_a == neg_b
}

pub fn build_question_bank_index(banks: &[QuestionBankInput]) -> QuestionBankIndex {
    let mut index = QuestionBankIndex::default();

    for bank in banks {
        if !bank.enabled {
            continue;
        }
        for q in &bank.questions {
            let qtype = normalize_question_type(&q.qtype);
            if !matches!(qtype.as_str(), "单选题" | "多选题" | "判断题") {
                continue;
            }
            let stem_norm = normalize_match_text(&q.prompt, true);
            if stem_norm.is_empty() {
                continue;
            }
            let stem_core = build_core_key(&stem_norm);
            let mut non_empty_options = Vec::new();
            for (i, raw) in q.options.iter().enumerate() {
                let cleaned = strip_leading_option_label(raw);
                let trimmed = if cleaned.is_empty() {
                    raw.trim().to_string()
                } else {
                    cleaned
                };
                if trimmed.is_empty() {
                    continue;
                }
                let norm = normalize_match_text(&trimmed, false);
                let letter = LETTERS
                    .get(i)
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| char::from(b'A' + (i as u8)).to_string());
                non_empty_options.push(NormalizedOption {
                    letter,
                    raw: trimmed,
                    core: build_core_key(&norm),
                    norm,
                });
            }

            let judge_verdict = if qtype == "判断题" {
                resolve_bank_judge_verdict(q)
            } else {
                None
            };

            let item_idx = index.items.len();
            index.by_stem.entry(stem_norm.clone()).or_default().push(item_idx);
            if !stem_core.is_empty() {
                index.by_core.entry(stem_core.clone()).or_default().push(item_idx);
            }
            index.items.push(IndexedBankEntry {
                bank_id: bank.id.clone(),
                bank_name: bank.name.clone(),
                priority: bank.priority,
                question: q.clone(),
                qtype,
                stem_norm,
                stem_core,
                non_empty_options,
                judge_verdict,
            });
        }
    }

    index
}

fn map_choice_answer_to_page(
    entry: &IndexedBankEntry,
    page_options: &[PageOption],
    ocr_tolerance: bool,
) -> Option<MappedAnswer> {
    if page_options.len() < 2 || entry.non_empty_options.len() != page_options.len() {
        return None;
    }

    let mut normalized_page_opts = Vec::with_capacity(page_options.len());
    let mut used_letters = HashSet::new();
    for opt in page_options {
        let letter = nfkc(&opt.letter).trim().to_uppercase();
        let cleaned = strip_leading_option_label(&opt.text);
        let raw = if cleaned.is_empty() {
            opt.text.trim().to_string()
        } else {
            cleaned
        };
        if letter.len() != 1
            || !letter.chars().next().unwrap().is_ascii_uppercase()
            || !used_letters.insert(letter.clone())
            || raw.is_empty()
        {
            return None;
        }
        let norm = normalize_match_text(&raw, false);
        if norm.is_empty() {
            return None;
        }
        normalized_page_opts.push(NormalizedOption {
            letter,
            raw,
            core: build_core_key(&norm),
            norm,
        });
    }

    let bank_norms: HashSet<&str> = entry.non_empty_options.iter().map(|o| o.norm.as_str()).collect();
    let page_norms: HashSet<&str> = normalized_page_opts.iter().map(|o| o.norm.as_str()).collect();
    if bank_norms.len() != entry.non_empty_options.len() || page_norms.len() != normalized_page_opts.len() {
        return None;
    }

    let mut bank_to_page: HashMap<&str, &NormalizedOption> = HashMap::new();
    let mut matched_page_letters: HashSet<&str> = HashSet::new();
    let mut min_opt_sim = 1.0_f64;

    // 第一轮：规范文本精确 1 对 1
    for b_opt in &entry.non_empty_options {
        let exact: Vec<&NormalizedOption> = normalized_page_opts
            .iter()
            .filter(|p| !matched_page_letters.contains(p.letter.as_str()) && p.norm == b_opt.norm)
            .collect();
        if exact.len() == 1 {
            bank_to_page.insert(&b_opt.letter, exact[0]);
            matched_page_letters.insert(&exact[0].letter);
        }
    }

    // 第二轮：核心键唯一匹配
    for b_opt in &entry.non_empty_options {
        if bank_to_page.contains_key(b_opt.letter.as_str()) || b_opt.core.is_empty() {
            continue;
        }
        let hits: Vec<&NormalizedOption> = normalized_page_opts
            .iter()
            .filter(|p| !matched_page_letters.contains(p.letter.as_str()) && p.core == b_opt.core)
            .collect();
        if hits.len() == 1 {
            bank_to_page.insert(&b_opt.letter, hits[0]);
            matched_page_letters.insert(&hits[0].letter);
        }
    }

    // 第三轮（OCR 容错）：严格保留数字/否定词且相似度 >= 0.90 唯一最优配对
    if ocr_tolerance && bank_to_page.len() < entry.non_empty_options.len() {
        for b_opt in &entry.non_empty_options {
            if bank_to_page.contains_key(b_opt.letter.as_str()) {
                continue;
            }
            let b_cmp = if b_opt.core.is_empty() { &b_opt.norm } else { &b_opt.core };
            let mut candidates: Vec<(&NormalizedOption, f64)> = normalized_page_opts
                .iter()
                .filter(|p| {
                    !matched_page_letters.contains(p.letter.as_str())
                        && preserves_numbers_and_negations(&b_opt.norm, &p.norm)
                })
                .map(|p| {
                    let p_cmp = if p.core.is_empty() { &p.norm } else { &p.core };
                    (p, text_similarity(b_cmp, p_cmp))
                })
                .filter(|(_, sim)| *sim >= 0.90)
                .collect();
            candidates.sort_by(|a, b| b.1.total_cmp(&a.1));
            if candidates.len() == 1 || (candidates.len() > 1 && candidates[0].1 - candidates[1].1 >= 0.05) {
                bank_to_page.insert(&b_opt.letter, candidates[0].0);
                matched_page_letters.insert(&candidates[0].0.letter);
                min_opt_sim = min_opt_sim.min(candidates[0].1);
            } else {
                return None;
            }
        }
    }

    if bank_to_page.len() != entry.non_empty_options.len() {
        return None;
    }

    let answer_letters: Vec<char> = nfkc(&entry.question.answer)
        .trim()
        .to_uppercase()
        .chars()
        .filter(|c| ('A'..='F').contains(c))
        .collect();
    if answer_letters.is_empty() {
        return None;
    }

    let mut mapped_letters: Vec<String> = Vec::new();
    let mut mapped_options: Vec<MappedOptionDetail> = Vec::new();
    for ch in &answer_letters {
        let key = ch.to_string();
        let mapped = bank_to_page.get(key.as_str())?;
        if !mapped_letters.contains(&mapped.letter) {
            mapped_letters.push(mapped.letter.clone());
            mapped_options.push(MappedOptionDetail {
                page_letter: mapped.letter.clone(),
                bank_letter: key,
                text: mapped.raw.clone(),
            });
        }
    }
    mapped_letters.sort();
    mapped_options.sort_by(|a, b| a.page_letter.cmp(&b.page_letter));

    let distinct_orig: HashSet<char> = answer_letters.iter().copied().collect();
    if entry.qtype == "单选题" && mapped_letters.len() != 1 {
        return None;
    }
    if entry.qtype == "多选题" && (mapped_letters.len() < 2 || mapped_letters.len() != distinct_orig.len()) {
        return None;
    }

    let mut orig_sorted: Vec<char> = distinct_orig.into_iter().collect();
    orig_sorted.sort();
    let orig_str: String = orig_sorted.into_iter().collect();
    let letters_str = mapped_letters.join("");
    let short_type = if entry.qtype == "单选题" { "单选" } else { "多选" };

    Some(MappedAnswer {
        canonical_key: format!("{}:{letters_str}", entry.qtype),
        reordered: letters_str != orig_str,
        single_answer_only: format!("{letters_str}（{short_type}）"),
        answer_display: letters_str.clone(),
        multi_token: letters_str.clone(),
        qa_answer: letters_str.clone(),
        letters: letters_str,
        mapped_options,
        fuzzy_score: if min_opt_sim < 1.0 {
            Some((min_opt_sim * 1000.0).round() / 1000.0)
        } else {
            None
        },
    })
}

fn map_judge_answer_to_page(entry: &IndexedBankEntry, page_options: &[PageOption]) -> Option<MappedAnswer> {
    let verdict = entry.judge_verdict.as_deref()?;
    if page_options.len() != 2 {
        return None;
    }

    let classified: Vec<(String, String, Option<String>)> = page_options
        .iter()
        .map(|opt| {
            let letter = nfkc(&opt.letter).trim().to_uppercase();
            let valid_letter = if letter.len() == 1 && letter.chars().next().unwrap().is_ascii_uppercase() {
                letter
            } else {
                String::new()
            };
            let raw = opt.text.trim().to_string();
            let v = parse_judge_verdict(&raw);
            (valid_letter, raw, v)
        })
        .collect();

    let true_opts: Vec<_> = classified.iter().filter(|x| x.2.as_deref() == Some("true")).collect();
    let false_opts: Vec<_> = classified.iter().filter(|x| x.2.as_deref() == Some("false")).collect();
    if true_opts.len() != 1 || false_opts.len() != 1 {
        return None;
    }

    let chosen = if verdict == "true" { true_opts[0] } else { false_opts[0] };
    let clean_word = strip_leading_option_label(&chosen.1)
        .trim_end_matches(|c: char| ".,;:?!。，；：？！ ".contains(c))
        .trim()
        .to_string();
    let display_word = if matches!(clean_word.as_str(), "正确" | "错误" | "对" | "错") {
        clean_word
    } else if verdict == "true" {
        "正确".to_string()
    } else {
        "错误".to_string()
    };
    let short_tf = if verdict == "true" { "对" } else { "错" };

    if !chosen.0.is_empty() {
        Some(MappedAnswer {
            canonical_key: format!("判断题:{}:{verdict}", chosen.0),
            letters: chosen.0.clone(),
            answer_display: format!("{} {display_word}", chosen.0),
            multi_token: format!("{}{short_tf}", chosen.0),
            single_answer_only: format!("{} {display_word}（判断）", chosen.0),
            qa_answer: format!("{}（{display_word}）", chosen.0),
            reordered: false,
            mapped_options: vec![MappedOptionDetail {
                page_letter: chosen.0.clone(),
                bank_letter: if verdict == "true" { "正确".into() } else { "错误".into() },
                text: display_word,
            }],
            fuzzy_score: None,
        })
    } else {
        Some(MappedAnswer {
            canonical_key: format!("判断题::{verdict}"),
            letters: String::new(),
            answer_display: display_word.clone(),
            multi_token: display_word.clone(),
            single_answer_only: format!("{display_word}（判断）"),
            qa_answer: display_word.clone(),
            reordered: false,
            mapped_options: vec![MappedOptionDetail {
                page_letter: String::new(),
                bank_letter: if verdict == "true" { "正确".into() } else { "错误".into() },
                text: display_word,
            }],
            fuzzy_score: None,
        })
    }
}

pub fn match_single_question(
    index: &QuestionBankIndex,
    page_question: &PageQuestion,
    options: &MatchOptions,
) -> MatchResult {
    let empty_result = |status: &str, reason: &str| MatchResult {
        status: status.to_string(),
        reason: Some(reason.to_string()),
        page_number: page_question.page_number,
        qtype: None,
        bank_id: None,
        bank_name: None,
        bank_names: vec![],
        bank_question: None,
        mapped: None,
        candidates: vec![],
    };

    if index.total() == 0 {
        return empty_result("miss", "empty_index");
    }
    if page_question.complete == Some(false) {
        return empty_result("uncertain", "incomplete_question");
    }

    let page_type = page_question
        .qtype
        .as_deref()
        .map(normalize_question_type)
        .unwrap_or_default();
    let stem_norm = normalize_match_text(&page_question.stem, true);
    if stem_norm.is_empty() {
        return empty_result("uncertain", "empty_stem");
    }
    let stem_core = build_core_key(&stem_norm);

    let mut seen = HashSet::new();
    let mut stem_candidates: Vec<(usize, f64)> = Vec::new();
    if let Some(list) = index.by_stem.get(&stem_norm) {
        for &idx in list {
            if seen.insert(idx) && (page_type.is_empty() || index.items[idx].qtype == page_type) {
                stem_candidates.push((idx, 1.0));
            }
        }
    }
    if let Some(list) = index.by_core.get(&stem_core) {
        for &idx in list {
            if seen.insert(idx) && (page_type.is_empty() || index.items[idx].qtype == page_type) {
                stem_candidates.push((idx, 1.0));
            }
        }
    }

    if stem_candidates.is_empty() && options.ocr_tolerance && stem_core.chars().count() >= 12 {
        for (idx, entry) in index.items.iter().enumerate() {
            if !page_type.is_empty() && entry.qtype != page_type {
                continue;
            }
            if !preserves_numbers_and_negations(&stem_norm, &entry.stem_norm) {
                continue;
            }
            let sim = text_similarity(&stem_core, &entry.stem_core);
            if sim >= 0.92 {
                stem_candidates.push((idx, sim));
            }
        }
        stem_candidates.sort_by(|a, b| b.1.total_cmp(&a.1));
    }

    if stem_candidates.is_empty() {
        return empty_result("miss", "stem_not_found");
    }

    let mut valid_hits: Vec<(&IndexedBankEntry, MappedAnswer, f64)> = Vec::new();
    for (idx, stem_sim) in stem_candidates {
        let entry = &index.items[idx];
        let mapped = if entry.qtype == "判断题" {
            map_judge_answer_to_page(entry, &page_question.options)
        } else {
            map_choice_answer_to_page(entry, &page_question.options, options.ocr_tolerance)
        };
        if let Some(mut m) = mapped {
            let score = stem_sim.min(m.fuzzy_score.unwrap_or(1.0));
            if score < 1.0 {
                m.fuzzy_score = Some((score * 1000.0).round() / 1000.0);
            }
            valid_hits.push((entry, m, score));
        }
    }

    if valid_hits.is_empty() {
        return empty_result("uncertain", "options_mismatch");
    }

    let distinct: HashSet<&str> = valid_hits.iter().map(|(_, m, _)| m.canonical_key.as_str()).collect();
    if distinct.len() > 1 {
        if options.resolve_conflict_by_priority {
            valid_hits.sort_by(|a, b| a.0.priority.cmp(&b.0.priority).then_with(|| b.2.total_cmp(&a.2)));
            if valid_hits.len() >= 2 && valid_hits[0].0.priority < valid_hits[1].0.priority {
                let (winner, mapped, _) = valid_hits.remove(0);
                return MatchResult {
                    status: "hit".to_string(),
                    reason: None,
                    page_number: page_question.page_number,
                    qtype: Some(winner.qtype.clone()),
                    bank_id: Some(winner.bank_id.clone()),
                    bank_name: Some(winner.bank_name.clone()),
                    bank_names: vec![winner.bank_name.clone()],
                    bank_question: Some(winner.question.clone()),
                    mapped: Some(mapped),
                    candidates: vec![],
                };
            }
        }
        return MatchResult {
            status: "conflict".to_string(),
            reason: Some("bank_answer_conflict".to_string()),
            page_number: page_question.page_number,
            qtype: None,
            bank_id: None,
            bank_name: None,
            bank_names: vec![],
            bank_question: None,
            mapped: None,
            candidates: valid_hits
                .iter()
                .map(|(e, m, _)| ConflictCandidate {
                    bank_name: e.bank_name.clone(),
                    answer: m.qa_answer.clone(),
                })
                .collect(),
        };
    }

    valid_hits.sort_by(|a, b| b.2.total_cmp(&a.2).then_with(|| a.0.priority.cmp(&b.0.priority)));
    let mut bank_names = Vec::new();
    for (e, _, _) in &valid_hits {
        if !bank_names.contains(&e.bank_name) {
            bank_names.push(e.bank_name.clone());
        }
    }
    let (winner, mapped, _) = valid_hits.remove(0);

    MatchResult {
        status: "hit".to_string(),
        reason: None,
        page_number: page_question.page_number,
        qtype: Some(winner.qtype.clone()),
        bank_id: Some(winner.bank_id.clone()),
        bank_name: Some(winner.bank_name.clone()),
        bank_names,
        bank_question: Some(winner.question.clone()),
        mapped: Some(mapped),
        candidates: vec![],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct GoldenCase {
        name: String,
        options: MatchOptions,
        page_question: PageQuestion,
        expect_status: String,
        expect_letters: Option<String>,
        expect_reordered: Option<bool>,
    }

    #[derive(Deserialize)]
    struct GoldenFixture {
        banks: Vec<QuestionBankInput>,
        cases: Vec<GoldenCase>,
    }

    #[test]
    fn rust_matcher_passes_shared_golden_suite() {
        let raw = include_str!("../../../../../packages/shared-core/tests/golden-matcher.json");
        let fixture: GoldenFixture = serde_json::from_str(raw).expect("valid golden fixture");
        let index = build_question_bank_index(&fixture.banks);
        assert_eq!(index.total(), 6, "停用题库不应计入 Rust 匹配索引");

        for tc in &fixture.cases {
            let res = match_single_question(&index, &tc.page_question, &tc.options);
            assert_eq!(res.status, tc.expect_status, "Rust Golden 用例失败: {}", tc.name);
            if let Some(expected_letters) = &tc.expect_letters {
                let got = res.mapped.as_ref().map(|m| m.letters.as_str()).unwrap_or("");
                assert_eq!(got, expected_letters.as_str(), "字母映射不一致: {}", tc.name);
            }
            if let Some(expected_reordered) = tc.expect_reordered {
                let got = res.mapped.as_ref().map(|m| m.reordered).unwrap_or(false);
                assert_eq!(got, expected_reordered, "换序标记不一致: {}", tc.name);
            }
        }
    }
}
