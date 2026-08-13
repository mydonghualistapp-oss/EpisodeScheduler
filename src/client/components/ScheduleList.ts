/**
 * Component for displaying the schedule of episode discussion posts.
 * Shows pending, posted, and failed posts with status badges.
 */
import type {ScheduleItem} from '../../shared/api.ts'
import {Icons} from './Icons.ts'

export class ScheduleList {
  private container: HTMLElement
  private items: ScheduleItem[] = []

  constructor(container: HTMLElement) {
    this.container = container
    this.render()
  }

  setSchedule(items: ScheduleItem[]): void {
    this.items = items
    this.renderList()
  }

  private formatDate(iso: string): string {
    if (!iso) return ''
    try {
      const d = new Date(iso)
      return d.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    } catch {
      return iso
    }
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="schedule-list">
        <h3 class="section-title">Schedule</h3>
        <div class="schedule-items"></div>
      </div>
    `
    this.renderList()
  }

  private renderList(): void {
    const el = this.container.querySelector('.schedule-items')!
    if (this.items.length === 0) {
      el.innerHTML = `<div class="schedule-empty">${Icons.calendar} No posts scheduled yet.<br>Track a show to see its episode schedule here.</div>`
      return
    }

    // Sort: pending/scheduled first, then by date
    const sorted = [...this.items].sort((a, b) => {
      const order = {
        pending: 0,
        scheduled: 1,
        posting: 2,
        posted: 3,
        retrying: 4,
        failed: 5,
      }
      const sa = order[a.status as keyof typeof order] ?? 9
      const sb = order[b.status as keyof typeof order] ?? 9
      if (sa !== sb) return sa - sb
      return (
        new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime()
      )
    })

    el.innerHTML = sorted
      .map(
        item => `
      <div class="schedule-item">
        <div class="schedule-main">
          <span class="schedule-title">${this.escapeHtml(item.showTitle)}</span>
          <span class="schedule-episode">S${item.seasonNumber}E${item.episodeNumber} — ${this.escapeHtml(item.title)}</span>
          <span class="schedule-time">${this.formatDate(item.scheduledAt)}</span>
        </div>
        <span class="schedule-status status-${item.status}">${item.status}</span>
      </div>
    `,
      )
      .join('')
  }

  private escapeHtml(text: string): string {
    const div = document.createElement('div')
    div.textContent = text
    return div.innerHTML
  }
}
