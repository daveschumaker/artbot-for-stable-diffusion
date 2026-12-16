# Batched image requests

ArtBot batches compatible images by default. It sends up to 20 images of
one prompt as a single AI Horde request (`params.n`). To send one request
per image, turn off **Settings → Generation → Batch image requests**.
Existing preferences are respected. Changing the setting affects only new
submissions, including when an older library is restored.

## What gets batched

ArtBot plans the requests for a submission before writing them to the pending queue.
All models, permutations and chunks enter IndexedDB in one transaction. If a write
fails, the form keeps the prompt so the entire submission can be retried.
Create shows both the image count and the planned number of Horde requests.
For up to six requests it also shows the sizes, such as 20 + 20 + 5.
It explains when random choices require separate requests.

Create and ControlNet count combinations before expanding them. The limit is
1,000 images per submission across all models, prompt variants and settings,
including when batching is off. A positive prompt must have text in every
combination. For example, `sun {rising|}` is valid, while `{sun|}` leaves one
prompt empty. Invalid plans keep the draft and queue nothing. Negative prompts
can still be empty.

- Each model of a multi-model request, and each multi-steps, multi-guidance,
  multi-clip, multi-denoise, sampler or prompt-matrix permutation, is still
  its own request. Each of those is then batched.
- More than 20 images are split into requests of at most 20 (45 → 20, 20, 5).
  The Horde rejects `n` above 20.
- Anything picked at random per image keeps one request per image: a random
  model, any-model (empty model), random sampler, random orientation, and a
  random trigger word (model autokeywords with more than one trigger). One
  request could only make that pick once.

A fixed seed stays as it is. The Horde gives every image of the request that
seed, which is what separate requests did (checked against the real Horde:
`n = 2`, seed 777, both images report 777). `seed_variation` is not sent.

With a random seed, the images are distinct but **their reported seeds repeat**:
a worker that takes several images of a request generates them as one batch
and reports one seed for all of them (real `n = 4` run: seeds
`A, A, B, B`, four different images). So the seed stored on a batched image
identifies its worker batch, and rerunning that seed alone may not reproduce
that exact image. Rows from single-image requests are unaffected.

The local kudos estimate accounts for step and sampler variants and applies
fixed overhead once per planned request. It is approximate. The calculator
uses AI Horde dry runs with the planned batch sizes. For 45 images it prices
20 once, doubles that quote, then adds the quote for 5. It reuses prices
across prompt and seed changes. Random choices may differ at submission.
For more than ten distinct request types it shows a message and makes no
calls. A failed or incomplete quote never displays a partial total.

`/status` reports `kudos` as the running total for the images finished so far.
Each newly saved image gets an equal share of the kudos not yet attributed
(`batchKudosAssigned` on the request row), so the saved values add up to the
Horde's total however the images arrive. ArtBot also records the running
request cost separately as `batchKudosTotal`. If a download fails permanently,
the first surviving gallery image carries any unassigned cost and records
the request total in `hordeRequestKudos`. An Error card shows the reported
total even when no image survived. A replacement request starts its own total.

## Data

No Dexie schema change. A new `db.version()` would stop the deployed build
(Dexie 3) opening the library after a rollback; see
[upgrade regression](upgrade-regression.md#dexie-4).

**Pending request row.** One per Horde request, with `batchSize` (the `n`
sent). `jobId` is the Horde request id once submitted. While running it also
holds `batchSavedIds`, `batchFailures`, `batchFinished`, `batchProcessing` and
`batchWaiting`.

Only rows with `batchSize` are batched. Every other row, including rows from
older versions and restored backups, is sent with `n = 1`. Those rows store
the size of the whole submission in `numImages`, so reading `n` from it would
turn 10 images into 100. Rerolls and edits strip the batch fields
(`cloneImageParams`).

**Completed images.** One row per image, as before, with `jobId` set to the
Horde's id for that generation (`hordeImageId`). It also records
`hordeRequestId` and `batchIndex`. `parentJobId` still groups one submission,
so the images show as related images. The gallery, image page, delete,
favorites and the cross-tab duplicate check all keep working on one image per
`jobId`. The deployed build ignores the extra fields and shows these images
normally.

Each saved batch image and its Done card commit in the same IndexedDB
transaction, along with the request’s saved generation ID and assigned kudos.
A restart followed by a 404 can therefore count exactly how many images remain.
The card holds the thumbnail and display metadata. Previewing or
copying the finished image loads the full gallery record by generation ID.

## Image counter

Each new generation saves a small `pendingImageCount` receipt in the library's
indexed settings store in the same transaction as the gallery image and Done
card. A failed save rolls back all three writes. Downloads, previews and
repairing cards for existing images do not increase the total. Cancelling a
batch counts the images that were actually saved.

ArtBot delivers the generation ID to its telemetry route after commit and on
startup. Failed deliveries back off up to one minute and resume on reconnect.
Malformed IDs and explicit invalid-generation responses skip only that receipt
so later images can still be counted.
The server sends the status service an `image_saved` event keyed by the SHA-256
digest of the generation ID. The service must record each key and increment
the count atomically, so repeated deliveries from a reload or another tab
have the same effect as one delivery.

Deploy support for keyed events on the status service first. Older browsers
still send unkeyed increments. If neither `ARTBOT_STATUS_API` nor `STATUS_API`
is configured, counting is disabled and the browser discards the receipt.
Clearing the library before delivery can lose outstanding counts. There is
no historical recount.

## Lifecycle

`checkCurrentJob` hands batch rows to `app/_utils/batchJobs.ts` for polling
and cancellation. `batchState.ts` describes the request state and cost sharing,
`batchResults.ts` handles collection and completion, and `batchDownloads.ts`
handles downloads and serialized saves.

The concurrency setting limits new submissions. Every claim counts outstanding
POSTs and accepted jobs in the same IndexedDB write transaction. Reducing the
limit leaves accepted requests polling. Tabs broadcast changed row IDs after
commit and reconcile the queue on focus or primary takeover. Both Pending
views reuse unchanged Done cards and show counts for saved, processing and
waiting images.

1. `/check` updates progress. A batch reports counts such as `processing: 3`.
   Each batch `/check`, `/status` and cancellation `DELETE` attempt has a
   30-second deadline through the response body. A timeout leaves the request
   available for another poll. Pending cancellation retries the same Horde ID.
2. `/status` returns every generation finished so far. It is fetched when the
   request is done or faulted, and at most every 15 seconds while images are
   still arriving (the Horde allows 10 status calls a minute per request).
   The request row records the fetch time so reloads and tab handoffs keep the interval.
3. ArtBot checkpoints the status and download URLs before collecting images.
   Up to three downloads run at once per tab. Saves run one at a time, with
   an IndexedDB duplicate check, while other requests continue polling.
4. Censored or faulted generations are skipped one at a time instead of
   failing the whole request. An ordinary failed download is retried for two
   minutes from the first failure, including time spent reloading. A 404 can
   still recover a known image URL. These retries do not submit new work.
5. When every image is saved, the request row is removed. Otherwise it stays
   as an Error row whose `batchSize` is the number still missing, with a
   message such as "2 of 3 images were saved. 1 couldn't be: 1 censored by the
   worker. Retry to request 1 more." Request again submits only the missing
   images and may cost additional kudos.
6. A 404 before anything is saved fails the request after a minute. After
   some images are saved, the rest are reported as not returned.
7. Cancelling during submission records the intent until the Horde returns its
   request ID. If the response is lost, Pending keeps an error warning that
   the Horde may have accepted the request. Checking a stalled single or batch
   polls its existing ID. Only failed requests offer Retry. Each retry gets a
   fresh temporary ID so an older tab cannot remove the replacement request.
   If DELETE fails, the queue retains the cancellation and retries
   after 5 seconds, doubling the interval up to one minute. After a confirmed
   cancellation, ArtBot stores the returned image URLs on the pending row and
   resumes saving them after reload or storage recovery. A library-scoped
   local storage receipt bridges an interrupted IndexedDB write. If neither
   copy survives and the Horde returns 404, Pending shows the unresolved result.
   A URL returned by DELETE can recover a previously timed-out download.
   Unavailable final download URLs back off from five seconds to one minute.
   Cancelling that row
   again offers to discard the remaining images. Clearing pending jobs starts
   cancellation for each queued batch without waiting for the others to save
   their images. It leaves processing jobs alone.

After a successful POST, ArtBot keeps the returned Horde ID in memory and in
a small local storage receipt until IndexedDB commits it to the pending row.
If a backup or storage error interrupts that write, queue recovery attaches the
ID to the original claim. A reload can recover it when local storage was
writable. If a removed or replaced claim receives a late acknowledgement,
ArtBot tracks the accepted request separately, cancels it, and collects any
finished images. A second tab uses the submitting tab's browser lock (or a
heartbeat where Web Locks are unavailable) to recognize an outstanding POST.
Pending shows “Cancelling…” until confirmation and “Saving finished images…”
while ArtBot collects the results. Polling resumes after a backup releases
the library lock.

Before rolling back to a build without batching support, finish or cancel
in-flight batches and let their images save. The older client can display
completed rows but cannot collect every generation of an active batch.
The unpatched legacy Pending page also expects the full output on its card.
Prepare the rollback build with the reader patch in the upgrade regression
guide before enabling batching. It resolves previews and copied settings
from the gallery and does not rewrite the library.

## Tests

- `app/_controllers/batchLifecycle.test.ts`: planning, splitting, `n` for
  legacy rows, partial results, censored, faulted, missing and undownloadable
  images, 404s, cancel, storage-full, two tabs, delete/favorite one image,
  reroll.
- `e2e/batchRequests.spec.ts`: the setting, a five-image batch arriving in
  two parts, reload mid-batch, 45 images, two tabs, cancel, deleting one
  image, batching off.
- Real AI Horde runs through the built app in a fresh browser (SDXL 1024×1024,
  about 47 kudos per image): 1 image through the batch path, `n = 3`, `n = 2`
  with a fixed seed, 21 images (sent as 20 + 1), and a 12-image request
  cancelled part-way. All images downloaded, decoded and saved under their own
  ids, with one POST per request, no duplicate submissions, and the
  cancellation keeping the images that had finished.
- Sealed production profiles, through `scripts/upgrade-comparison/compare.mjs`
  with `--batching` (see [upgrade regression](upgrade-regression.md)). The
  fake Horde in `horde.mjs` returns `n` images per request.
