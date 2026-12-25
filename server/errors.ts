/** Something the person can understand and fix. The message goes to the screen. */
export class UserError extends Error { constructor(message: string, readonly status = 400) { super(message) } }
