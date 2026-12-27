// Recorded native observations only. Recompute the experiment, confidence
// analysis and all artifacts, and require the original receipt before display.
// Check with pnpm test tests/assist-refinement.test.mjs (replay assertion).
export const referenceCounts = {
  heron: {
    receipt: "037ed6319c6d7e04bbc7bc2777fc1a0bc6608af74b979c25d19009e530801572",
    pilot: [0, 1, 4, 4, 21, 71, 126, 246, 405, 0, 0, 1, 1, 9, 23, 93, 241, 435, 0, 0, 0, 0, 2, 16, 88, 282, 509, 0, 0, 0, 0, 0, 8, 85, 288, 575],
    fresh: [1042, 839, 2116, 2037, 2398, 2418, 2689, 2799, 2920, 3273, 3213, 3622, 218, 117, 862, 703, 1190, 1101, 1600, 1549, 2040, 2174, 3529, 3982, 112, 51, 679, 541, 1104, 1053, 1551, 1643, 2151, 2297, 3988, 4554],
  },
  qccd: {
    receipt: "60e0b5a89ac4b0c073f09b3cc1d1ebacbe6748a284977d434c993ef95117de5e",
    pilot: [0, 1, 4, 8, 18, 61, 123, 283, 409, 0, 0, 1, 2, 1, 19, 106, 258, 453, 0, 0, 0, 0, 4, 17, 93, 264, 501, 0, 0, 0, 0, 0, 7, 70, 279, 559],
    fresh: [1079, 836, 2162, 2055, 2399, 2483, 2639, 2877, 2909, 3256, 3255, 3590, 208, 119, 868, 641, 1183, 1067, 1631, 1638, 2152, 2219, 3548, 4009, 113, 62, 642, 567, 1080, 1022, 1637, 1572, 2117, 2349, 4035, 4575],
  },
}
