/**
 * Orphan cleanup for multi-step skills.
 *
 * Skills make many sequential LMS calls after creating a resource (set title,
 * add N questions, submit, attach). If any step throws, the already-created
 * resource is left orphaned on the LMS. Wrap the post-create steps in
 * `cleanupOnError` so a mid-flow failure deletes the partial resource and
 * surfaces a clear error instead of leaking an empty/incomplete item.
 *
 *   const id = (await lmsClient.post('/api/poll', ...)).data?.data?.id;
 *   return cleanupOnError('/api/poll', id, async () => {
 *     // ...title, questions, submit, attach...
 *     return { status: 'ok', poll_id: id, ... };
 *   });
 */
import lmsClient from '../lmsClient.js';

export async function cleanupOnError(deletePath, id, run) {
  try {
    return await run();
  } catch (err) {
    if (id) {
      await lmsClient.delete(`${deletePath}/${id}`).catch(() => {}); // best-effort
    }
    throw err;
  }
}
