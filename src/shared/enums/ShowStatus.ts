/**
 * Standardized show status values used across the application.
 * Using const object pattern for erasable syntax compatibility.
 */
export const ShowStatus = {
  Running: 'Running',
  Ended: 'Ended',
  ToBeDetermined: 'To Be Determined',
  InDevelopment: 'In Development',
  Cancelled: 'Cancelled',
} as const

export type ShowStatus = (typeof ShowStatus)[keyof typeof ShowStatus]
