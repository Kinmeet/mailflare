// Kept in the system (upstream keeps its drive upload client in src/lib/drive-client) so the Takeout importer in
// server/lib/import can use it without the Drive app.
/** Where an upload's bytes come from: a picked File, or an entry read out of a zip. Parts are asked for in increasing order. */
export type DriveUploadSource = {
  name: string
  size: number
  type: string
  /** Same name, size and fingerprint in the same folder continues an interrupted upload. */
  fingerprint: string
  readPart(index: number, partSize: number): Promise<Blob>
  /** Called after the last part and before the upload is completed; a throw discards the upload on the server. */
  verify?(): Promise<void>
}
