export function validationIssue(field: string, expected: string, value: unknown) {
  let received: string | number | boolean | null
  if (typeof value === 'string') {
    if (/(?:path|token|password|secret|key|text|label|speaker|content)$/i.test(field) || /(?:doc\.name|setProjectName\.name)$/.test(field)) {
      received = '<redacted string>'
    } else {
      received = value.length > 80 ? `<string of ${value.length} characters>` : value
    }
  } else if (Array.isArray(value)) {
    received = `<array of ${value.length} items>`
  } else if (typeof value === 'number') {
    received = Number.isFinite(value) ? value : String(value)
  } else if (typeof value === 'boolean' || value === null) {
    received = value
  } else {
    received = value === undefined ? '<missing>' : `<${typeof value}>`
  }
  return { field, expected, received }
}

export type ValidationIssue = ReturnType<typeof validationIssue> & { reason?: string }

export class InputError extends Error {
  constructor(readonly issue: ValidationIssue, message?: string) {
    super(message ?? `${issue.field} must be ${issue.expected}. Received ${JSON.stringify(issue.received)}.`)
  }
}

export function invalidField(field: string, expected: string, value: unknown, message?: string): InputError {
  return new InputError(validationIssue(field, expected, value), message)
}
