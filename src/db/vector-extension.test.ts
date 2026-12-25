import { describe, expect, it, vi } from "vitest";
import { VECTOR_EXTENSION_MESSAGE, vectorExtensionMissing } from "@/db/vector-extension";

describe("extensão vector na subida", () => {
  it("só acusa com o módulo ligado e sem a extensão", async () => {
    const read = vi.fn(async () => false);

    expect(await vectorExtensionMissing(false, read)).toBe(false);
    expect(read).not.toHaveBeenCalled();
    expect(await vectorExtensionMissing(true, read)).toBe(true);
    expect(await vectorExtensionMissing(true, async () => true)).toBe(false);
    expect(VECTOR_EXTENSION_MESSAGE).toContain("CREATE EXTENSION vector");
  });
});
