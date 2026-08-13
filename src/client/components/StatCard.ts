/**
 * Reusable stat card component for the dashboard.
 * Displays a single metric (e.g. "Upcoming", "Published") in a card
 * with the same visual style as show cards (border, shadow, hover).
 */
export class StatCard {
  private container: HTMLElement
  private valueEl: HTMLElement | null = null

  constructor(container: HTMLElement, label: string) {
    this.container = container
    this.container.className = 'summary-card'
    this.container.innerHTML = `
      <div class="summary-value">—</div>
      <div class="summary-label">${this.esc(label)}</div>
    `
    this.valueEl = this.container.querySelector('.summary-value')
  }

  /** Update the displayed number or text. */
  setValue(value: string): void {
    if (this.valueEl) this.valueEl.textContent = value
  }

  /** Update with a custom color (e.g. green/red for sync status). */
  setValueWithColor(value: string, color: string, title?: string): void {
    if (!this.valueEl) return
    this.valueEl.textContent = value
    this.valueEl.style.color = color
    if (title) this.valueEl.title = title
  }

  private esc(text: string): string {
    const div = document.createElement('div')
    div.textContent = text
    return div.innerHTML
  }
}
