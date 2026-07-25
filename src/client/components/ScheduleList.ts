/**
 * Component for displaying the upcoming schedule of episode discussion posts.
 * Shows status badges (pending/posted/failed) and supports empty states.
 */
export class ScheduleList {
  private container: HTMLElement
  private items: Array<{title: string; time: string; status: string}> = []

  constructor(container: HTMLElement) {
    this.container = container
    this.render()
  }

  setSchedule(items: Array<{title: string; time: string; status: string}>): void {
    this.items = items
    this.renderList()
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="schedule-list">
        <h3 class="section-title">Upcoming Schedule</h3>
        <div class="schedule-items"></div>
      </div>
    `
    this.renderList()
  }

  private renderList(): void {
    const el = this.container.querySelector('.schedule-items')!
    if (this.items.length === 0) {
      el.innerHTML = '<div class="schedule-empty">📅 No upcoming posts scheduled.<br>Go to the <strong>Search</strong> tab to find and track shows!</div>'
      return
    }
    el.innerHTML = this.items
      .map(
        (item) => `
      <div class="schedule-item">
        <span class="schedule-title">${item.title}</span>
        <span class="schedule-time">${item.time}</span>
        <span class="schedule-status status-${item.status}">${item.status}</span>
      </div>
    `,
      )
      .join('')
  }
}