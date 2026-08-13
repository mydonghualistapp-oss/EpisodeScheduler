/**
 * Low-level markdown rendering utilities.
 * Handles the common markdown patterns used in Reddit posts.
 *
 * TODO: Implement markdown table rendering.
 * TODO: Implement spoiler tags, headers, lists.
 * TODO: Implement Reddit-specific markdown quirks.
 */
export class MarkdownFormatter {
  /** Create a markdown link. */
  link(text: string, url: string): string {
    return `[${text}](${url})`
  }

  /** Create a markdown table from rows. */
  table(headers: string[], rows: string[][]): string {
    // TODO: Render markdown table with alignment
    return [
      headers.join(' | '),
      headers.map(() => '---').join(' | '),
      ...rows.map(r => r.join(' | ')),
    ].join('\n')
  }

  /** Create a markdown bold text. */
  bold(text: string): string {
    return `**${text}**`
  }

  /** Create a markdown italic text. */
  italic(text: string): string {
    return `*${text}*`
  }

  /** Create a markdown code block. */
  codeBlock(code: string, language?: string): string {
    const lang = language ?? ''
    return `\`\`\`${lang}\n${code}\n\`\`\``
  }
}
