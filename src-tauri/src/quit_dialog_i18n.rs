use crate::quit_guard::QuitPrompt;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum QuitDialogLanguage {
    Zh,
    En,
}

impl QuitDialogLanguage {
    pub(crate) fn from_wire(value: &str) -> Option<Self> {
        match value {
            "zh" => Some(Self::Zh),
            "en" => Some(Self::En),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct QuitDialogCopy {
    pub(crate) title: &'static str,
    pub(crate) cancel_button: &'static str,
    pub(crate) background_button: &'static str,
    pub(crate) quit_button: &'static str,
}

pub(crate) fn dialog_copy(language: QuitDialogLanguage) -> QuitDialogCopy {
    match language {
        QuitDialogLanguage::Zh => QuitDialogCopy {
            title: "确定要退出 Agent Neo 吗？",
            cancel_button: "取消",
            background_button: "后台继续",
            quit_button: "停止并退出",
        },
        QuitDialogLanguage::En => QuitDialogCopy {
            title: "Quit Agent Neo?",
            cancel_button: "Cancel",
            background_button: "Keep Running in Background",
            quit_button: "Stop and Quit",
        },
    }
}

pub(crate) fn background_hint(language: QuitDialogLanguage) -> &'static str {
    match language {
        QuitDialogLanguage::Zh => "Agent Neo 会在后台继续运行，以便执行定时任务。如需完全退出，请点击菜单栏图标 → 完全退出。",
        QuitDialogLanguage::En => "Agent Neo keeps running in the background so your scheduled tasks run. To quit completely, use the menu bar icon → Quit Completely.",
    }
}

macro_rules! en_three_button_prompt {
    ($lead:literal) => {
        concat!(
            $lead,
            "\n\n",
            "Keep Running in Background: Close the window; tasks and scheduled tasks will continue\u{a0}running",
            "\n\n",
            "Stop and Quit: Stop all tasks (including scheduled tasks) and\u{a0}quit",
        )
    };
}

pub(crate) fn prompt_text(
    prompt: QuitPrompt,
    offers_background_continue: bool,
    language: QuitDialogLanguage,
) -> &'static str {
    match (language, offers_background_continue, prompt) {
        (QuitDialogLanguage::Zh, true, QuitPrompt::RunningTasks) => {
            "有任务正在运行。\n\n后台继续：关闭窗口，任务和定时任务照常运行\n\n停止并退出：停止全部任务（含定时任务）并退出"
        }
        (QuitDialogLanguage::Zh, true, QuitPrompt::Both) => {
            "有任务正在运行，也有定时任务。\n\n后台继续：关闭窗口，任务和定时任务照常运行\n\n停止并退出：停止全部任务（含定时任务）并退出"
        }
        (QuitDialogLanguage::Zh, true, QuitPrompt::Unverified) => {
            "无法确认是否有任务在运行。\n\n后台继续：关闭窗口，任务和定时任务照常运行\n\n停止并退出：停止全部任务（含定时任务）并退出"
        }
        (QuitDialogLanguage::Zh, false, QuitPrompt::RunningTasks) => {
            "有任务正在运行。退出将停止这些任务。"
        }
        (QuitDialogLanguage::Zh, false, QuitPrompt::Both) => {
            "有任务正在运行，也有定时任务。退出将停止运行中的任务和定时任务。"
        }
        (QuitDialogLanguage::Zh, false, QuitPrompt::Unverified) => {
            "无法确认是否有任务在运行。退出将停止运行中的任务和定时任务。"
        }
        (QuitDialogLanguage::En, true, QuitPrompt::RunningTasks) => {
            en_three_button_prompt!("Tasks are currently running.")
        }
        (QuitDialogLanguage::En, true, QuitPrompt::Both) => {
            en_three_button_prompt!("Tasks are currently running, and there are scheduled tasks.")
        }
        (QuitDialogLanguage::En, true, QuitPrompt::Unverified) => {
            en_three_button_prompt!("Unable to confirm whether tasks are running.")
        }
        (QuitDialogLanguage::En, false, QuitPrompt::RunningTasks) => {
            "Tasks are currently running. Quitting will stop these tasks."
        }
        (QuitDialogLanguage::En, false, QuitPrompt::Both) => {
            "Tasks are currently running, and there are scheduled tasks. Quitting will stop the running tasks and scheduled tasks."
        }
        (QuitDialogLanguage::En, false, QuitPrompt::Unverified) => {
            "Unable to confirm whether tasks are running. Quitting will stop the running tasks and scheduled tasks."
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::quit_guard::{quit_prompt_text, QuitAnswerAction, QuitPrompt};

    #[test]
    fn three_button_body_separates_lead_with_one_blank_line() {
        for language in [QuitDialogLanguage::Zh, QuitDialogLanguage::En] {
            let copy = dialog_copy(language);
            for prompt in [
                QuitPrompt::RunningTasks,
                QuitPrompt::Both,
                QuitPrompt::Unverified,
            ] {
                let three = prompt_text(prompt, true, language);
                let parts: Vec<_> = three.split("\n\n").collect();
                assert_eq!(parts.len(), 3);
                assert!(parts[1].starts_with(copy.background_button));
                assert!(parts[2].starts_with(copy.quit_button));
                assert!(parts
                    .iter()
                    .all(|part| !part.is_empty() && !part.contains('\n')));
                assert!(!prompt_text(prompt, false, language).contains('\n'));
            }
        }
    }

    #[test]
    fn localized_copy_covers_all_prompts_and_button_sets() {
        let prompts = [
            QuitPrompt::RunningTasks,
            QuitPrompt::Both,
            QuitPrompt::Unverified,
        ];
        for language in [QuitDialogLanguage::Zh, QuitDialogLanguage::En] {
            let copy = dialog_copy(language);
            for offers_background_continue in [true, false] {
                for (index, left) in prompts.iter().enumerate() {
                    for right in prompts.iter().skip(index + 1) {
                        assert_ne!(
                            quit_prompt_text(*left, offers_background_continue, language),
                            quit_prompt_text(*right, offers_background_continue, language)
                        );
                    }
                }
            }
            for prompt in prompts {
                let three = quit_prompt_text(prompt, true, language);
                let two = quit_prompt_text(prompt, false, language);
                assert!(!three.is_empty() && !two.is_empty());
                assert_ne!(three, two);
                assert!(three.contains(copy.background_button));
                assert!(three.contains(copy.quit_button));
                assert!(!two.contains(copy.background_button));
            }
        }
    }

    #[test]
    fn background_hint_names_the_full_quit_menu_item_in_both_languages() {
        assert!(background_hint(QuitDialogLanguage::Zh).contains("菜单栏图标 → 完全退出"));
        assert!(background_hint(QuitDialogLanguage::En).contains("menu bar icon → Quit Completely"));
    }

    #[test]
    fn english_dialog_labels_are_pinned_and_cancel_is_safe() {
        let copy = dialog_copy(QuitDialogLanguage::En);
        assert_eq!(copy.cancel_button, "Cancel");
        assert_eq!(copy.background_button, "Keep Running in Background");
        assert_eq!(copy.quit_button, "Stop and Quit");
        assert_eq!(
            crate::resident_host::quit_dialog_button_set(true, QuitDialogLanguage::En)
                .dialog_answer_action(Some(copy.cancel_button)),
            QuitAnswerAction::StayRunning
        );
    }

    #[test]
    fn english_three_button_explanations_join_last_two_words_with_nbsp() {
        for prompt in [
            QuitPrompt::RunningTasks,
            QuitPrompt::Both,
            QuitPrompt::Unverified,
        ] {
            let body = quit_prompt_text(prompt, true, QuitDialogLanguage::En);
            let parts: Vec<&str> = body.split("\n\n").collect();
            assert_eq!(parts.len(), 3);
            for paragraph in &parts[1..3] {
                assert_eq!(*paragraph, paragraph.trim());
                let words: Vec<&str> = paragraph.split_whitespace().collect();
                assert!(
                    words.len() >= 2,
                    "expected at least two words in paragraph: {paragraph:?}"
                );
                let second_last = words[words.len() - 2];
                let last = words[words.len() - 1];
                let expected_tail = format!("{second_last}\u{a0}{last}");
                let Some(before_tail) = paragraph.strip_suffix(&expected_tail) else {
                    panic!(
                        "expected U+00A0 (and no other whitespace) between last two words {second_last:?} and {last:?} in {paragraph:?}"
                    );
                };
                assert!(
                    before_tail.ends_with(' ') && !before_tail.contains('\u{a0}'),
                    "expected a regular space before the final two-word NBSP pair in {paragraph:?}"
                );
            }
        }
    }
}
