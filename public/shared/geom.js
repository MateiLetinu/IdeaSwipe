// Board measurements
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Geom = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const CW = 176, CH = 128, GAP = 12, PAD = 16, HEAD = 44;
  const COLW = 440, CGAP = 32; // three columns

  const NOTE_COLORS = {
    yellow: '#ffd45e', orange: '#ffab6b', pink: '#ff8fb1', purple: '#c4a3ff', blue: '#85c1ff', green: '#8fe0a6',
  };
  const COLOR_NAMES = Object.keys(NOTE_COLORS);

  const notesIn = (board, cid) =>
    Object.values(board.notes).filter((n) => n.cid === cid).sort((a, b) => a.ord - b.ord);

  function clusterSize(n) {
    const cols = n > 1 ? 2 : 1;
    const rows = Math.max(1, Math.ceil(n / cols));
    return { cols, w: PAD * 2 + cols * CW + (cols - 1) * GAP, h: HEAD + rows * CH + (rows - 1) * GAP + PAD };
  }

  // Spot for a new cluster
  function freeSpot(board) {
    const cls = Object.values(board.clusters);
    const bottoms = [0, 1, 2].map((i) => {
      const x = i * COLW;
      let b = -CGAP;
      for (const c of cls) {
        const s = clusterSize(notesIn(board, c.id).length);
        if (c.x < x + COLW - CGAP && c.x + s.w > x) b = Math.max(b, c.y + s.h);
      }
      return b;
    });
    const i = bottoms.indexOf(Math.min(...bottoms));
    return { x: i * COLW, y: bottoms[i] + CGAP };
  }

  // Least used colour
  function freeColor(board) {
    const used = {};
    for (const c of Object.values(board.clusters)) used[c.color] = (used[c.color] || 0) + 1;
    return COLOR_NAMES.slice().sort((a, b) => (used[a] || 0) - (used[b] || 0))[0];
  }

  // strokes: pencil lines.
  const emptyBoard = () => ({ clusters: {}, notes: {}, strokes: {} });
  // Fill in missing parts
  const normalize = (b) => ({ clusters: b?.clusters || {}, notes: b?.notes || {}, strokes: b?.strokes || {} });

  return { CW, CH, GAP, PAD, HEAD, NOTE_COLORS, COLOR_NAMES, notesIn, clusterSize, freeSpot, freeColor, emptyBoard, normalize };
});
