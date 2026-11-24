// Added to __tests__/session-rounds-db.test.ts at commit 41ec240 (inside the same describe, next to the AUDIT: tests
// from ordering-audit-reproductions.patch). Uses that file's helpers: openTable, add, rowsOf, sendRound, key, age.
// Like the other AUDIT tests it asserts the CURRENT behaviour; invert it when F05b is fixed.
  it("AUDIT F05b: after a committed send, the client's re-read basket is empty, so the original key is never reused; a later add gets a NEW submission", async () => {
    const { captain } = await openTable();
    await add(captain.token, TEA, TEA_R);
    const reviewed = await rowsOf(captain.token);
    const keyA = key();
    const first = await sendRound(captain.token, reviewed, keyA);           // commits; imagine the response is lost
    expect(first.ok).toBe(true);
    // What the client does on retry: GET the basket first. Consumed rows are gone.
    expect(await rowsOf(captain.token)).toEqual([]);
    expect(await sendRound(captain.token, [], keyA)).toEqual({ ok: false, reason: "nothing_to_send" });
    // The server CAN replay if it is given the original rows and key...
    const replay = await sendRound(captain.token, reviewed, keyA);
    expect(replay.ok && (replay as { replayed: boolean }).replayed).toBe(true);
    // ...but if someone adds a dish meanwhile, the client's fresh read yields different rows, hence a new key and a NEW order round.
    await add(captain.token, TEA, TEA_R);
    expect(await sendRound(captain.token, await rowsOf(captain.token), key())).toMatchObject({ ok: false, reason: "too_fast" }); // the 10 s guard blocks it...
    await age(11);                                                                                                               // ...but only for 10 s
    const second = await sendRound(captain.token, await rowsOf(captain.token), key());
    expect(second.ok).toBe(true);
    expect((second as { submissionId: string }).submissionId).not.toBe((first as { submissionId: string }).submissionId);
  });
