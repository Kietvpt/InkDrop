export function parseOcrMarkdown(rawText: string): {
  title: string;
  markdownBody: string;
  detectedTasks: string[];
} {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:markdown|md)?\r?\n/i, '')
    .replace(/\r?\n```\s*$/, '')
    .trim();

  const lines = cleaned.split(/\r?\n/);
  let title = 'Ghi chú viết tay';
  const detectedTasks: string[] = [];

  for (const line of lines) {
    const headingMatch = /^#\s+(.+)$/.exec(line.trim());
    if (headingMatch && title === 'Ghi chú viết tay') {
      title = headingMatch[1]!.trim();
    }
    const taskMatch = /^[-*]\s+\[\s\]\s+(.+)$/.exec(line.trim());
    if (taskMatch) {
      detectedTasks.push(taskMatch[1]!.trim());
    }
  }

  return {
    title,
    markdownBody: cleaned,
    detectedTasks,
  };
}

export function buildHandwritingOcrPrompt(params: {
  languageHint?: string;
  projectContextHint?: string;
}): string {
  const lang = params.languageHint ?? 'vi+en';
  const project = params.projectContextHint
    ? `Ngữ cảnh dự án hiện tại: "${params.projectContextHint}".`
    : '';
  return [
    `Bạn là trợ lý OCR chuyên đọc ảnh ghi chú viết tay (${lang}) cho lập trình viên.`,
    project,
    'Yêu cầu đầu ra chuẩn Markdown thuần (không bọc thêm giải thích thừa):',
    '1. Dòng đầu tiên là tiêu đề cấp 1 (`# <Tiêu đề ngắn gọn>`).',
    '2. Giữ nguyên thuật ngữ kỹ thuật, tên file, mã SDD/AC và ý chính rõ ràng.',
    '3. Nếu trong ảnh có sơ đồ/luồng vẽ tay, chuyển sang khối ```mermaid``` tương ứng.',
    '4. Nếu có danh sách việc cần làm / action items, trình bày dạng `- [ ] <nội dung>`.',
  ]
    .filter(Boolean)
    .join('\n');
}
