import type { ParsedSkill } from '@shared/contract/agentSkill';
import type { Language } from './index';

// Picker summaries only. Keep the original descriptions searchable and never
// substitute a built-in summary for a project or personal skill with the same ID.
const builtinSkills = new Map<string, string>([
  ['batch-research', 'Research a list of subjects and summarize the findings'],
  ['brainstorm', 'Explore requirements before starting creative work'],
  ['brainstorming', 'Clarify intent, requirements and design before starting work'],
  ['commit', 'Create a Git commit with a generated message'],
  ['competitor-teardown', 'Compare a competitor’s features and decide what to adopt'],
  ['computer-housekeeper', 'Check your computer, clean up files and diagnose network problems'],
  ['contract-review', 'Identify key contract terms, risks and suggested changes'],
  ['copywriting', 'Write marketing copy for landing pages, ads and email'],
  ['create-role', 'Define a reusable expert through a conversation'],
  ['create-team', 'Draft a team workflow and confirm it before saving'],
  ['data-analysis-helper', 'Analyze spreadsheet data and chart the results'],
  ['data-cleaning', 'Clean and standardize spreadsheet data'],
  ['debug', 'Investigate the root cause of a problem before fixing it'],
  ['deck-outline', 'Plan a presentation with one idea per slide and separate speaker notes'],
  ['distill', 'Turn repeated work into a reusable command or skill'],
  ['docker', 'Manage Docker containers and images'],
  ['dream', 'Review recent sessions and save useful lessons'],
  ['edit-role', 'Update an expert’s description, tools or instructions'],
  ['explain', 'Explain what code does and how it works'],
  ['file-organizer', 'Sort files by type and find duplicates'],
  ['frontend-slides', 'Create a presentation and export it to PowerPoint or PDF'],
  ['image-ocr-search', 'Extract and search text from images'],
  ['implementation-closure', 'Finish implementation, check changes and run regression tests'],
  ['industry-scan', 'Research an industry and compare evidence across sources'],
  ['internal-comms', 'Write status reports, leadership updates, announcements and FAQs'],
  ['literature-review', 'Compare studies and identify gaps in the literature'],
  ['meeting-summary', 'Turn meeting recordings or transcripts into decisions and action items'],
  ['merge', 'Choose how to integrate completed work and clean up'],
  ['monthly-review', 'Turn weekly reports into a monthly review of progress and outcomes'],
  ['multi-source-verification', 'Check a claim against independent sources'],
  ['notes-humanizer', 'Rewrite generated text in your own voice'],
  ['opencli-search', 'Search sites that require sign-in or browser interaction'],
  ['paper-distillation', 'Summarize a paper with references to pages, charts and tables'],
  ['photo-archive', 'Organize photos by person or scene'],
  ['ppt', 'Create slides and export them to PowerPoint or PDF'],
  ['prd-authoring', 'Write product requirements with acceptance criteria'],
  ['project-retro', 'Review a project timeline, causes and next steps'],
  ['refactor', 'Restructure code for readability and easier maintenance'],
  ['requirement-elicitation', 'Clarify requirements, constraints and success criteria'],
  ['research-brief-and-split', 'Break a research question into smaller tasks'],
  ['research-monitor', 'Track research updates on a topic'],
  ['review', 'Review code changes'],
  ['review-prep', 'Prepare for a product review'],
  ['reviewer-facing-delivery', 'Prepare changes and supporting evidence for review'],
  ['self-awareness', 'Review available capabilities and limitations'],
  ['task-brief-builder', 'Turn a request into a task brief'],
  ['tdd', 'Write tests before implementing changes'],
  ['test', 'Run tests and analyze failures'],
  ['topic-to-draft', 'Develop a topic into a first draft'],
  ['triage', 'Assess an issue and decide what to do next'],
  ['user-research-synthesis', 'Summarize insights from user research'],
  ['verify', 'Verify results before reporting completion'],
  ['weekly-report-synthesis', 'Combine updates into a weekly report'],
  ['work-review', 'Check completed work against requirements'],
  ['xhs-post-crafting', 'Draft a Xiaohongshu post'],
  ['xlsx', 'Create and edit spreadsheets'],
]);

export function skillRowDescription(skill: ParsedSkill, language: Language) {
  if (language === 'en' && (skill.source === 'builtin' ||
    (skill.source === 'cloud' && skill.name === 'file-organizer' &&
      skill.description === '整理目录中的文件：按类型分类、检测重复、排序文件'))) {
    return builtinSkills.get(skill.name) ?? skill.description;
  }
  return skill.description;
}

export const builtinPromptDescriptions = new Map<string, string>([
  ['init', 'Draft CLAUDE.md from this project without overwriting an existing file'],
  ['init-memory', 'Draft project notes for review without replacing existing entries'],
]);
