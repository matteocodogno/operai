/**
 * The time limit on the bucket calls made while a desk ticket's row is held (specs/20261221-service-desk-portal R-B3),
 * with the REAL S3 client against a local server that never answers.
 */
import { afterAll, describe, expect, it } from "bun:test";
import { S3Client } from "@aws-sdk/client-s3";
import { BUCKET_CALL_LIMIT_MS, createStorage } from "./storage";

let requests = 0;
let abandoned = 0;
const silent = Bun.serve({
  port: 0,
  idleTimeout: 0,
  fetch(request) {
    requests++;
    return new Promise<Response>(() => request.signal.addEventListener("abort", () => abandoned++));
  },
});
afterAll(() => void silent.stop(true));

const client = new S3Client({
  region: "eu-central-1",
  endpoint: `http://127.0.0.1:${silent.port}`,
  forcePathStyle: true,
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

describe("a bucket that does not answer", () => {
  it("is given 4 s", () => expect(BUCKET_CALL_LIMIT_MS).toBe(4_000));

  for (const call of ["headObject", "deleteObject"] as const) {
    it(`${call} gives up at the limit and aborts its request`, async () => {
      const [before, gone] = [requests, abandoned];
      const storage = createStorage({ client, bucket: "activities", limitMs: 300 });
      const from = Date.now();

      await expect(storage[call]("activities/t/f")).rejects.toMatchObject({ name: "BucketTimeout" });

      expect(Date.now() - from).toBeGreaterThanOrEqual(290);
      expect(Date.now() - from).toBeLessThan(2_000);
      await Bun.sleep(100);
      expect([requests - before, abandoned - gone]).toEqual([1, 1]);
    });
  }
});
