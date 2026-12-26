/*
MIT License

Copyright (c) 2026 MiniMax Code

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
// Adapted from MiniMax Code packages/local-runtime-v2/src/service/assignment/
// state/origin-routing.ts, verdict/review-give-up.ts, closed-task-background.service.ts.
import type { AssignmentCompletion, AssignmentFacts } from "./assignment-store.js";

export const MAX_VERDICT_RETRIES = 2;

export function reviewRetry(task: AssignmentFacts): boolean {
  // Attempts are incremented before dispatch; a retry belongs only to this report key.
  return task.reviewAttempts <= MAX_VERDICT_RETRIES;
}

export function failureKey(task: AssignmentFacts, detail: string): string {
  const error = ((detail ?? "").split(/\r?\n/)[0] ?? "").trim().slice(0, 200);
  return `${task.sessionId}:${task.assignedAt}:failed:${error}`;
}

export function reopensOnBackgroundResult(completion: AssignmentCompletion): boolean {
  return (
    completion.automatic === true &&
    completion.state === "completed" &&
    completion.by === "assigner" &&
    completion.reason === "review_passed"
  );
}
