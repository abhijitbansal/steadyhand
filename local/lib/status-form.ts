/** The body the Advanced status form posts. The apply method is sent only when one was chosen ("(unchanged)" sends none). */
export function statusPayload(job: string, status: string, applyMethod: string): Record<string, unknown> {
  return { action: "set-status", job, status, ...(applyMethod ? { applyMethod } : {}) };
}
