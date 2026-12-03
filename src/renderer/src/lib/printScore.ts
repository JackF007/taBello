import { AlphaTabApi, LayoutMode, LogLevel, NotationElement } from '@coderline/alphatab';
import { requireApi } from '@/lib/api';

// The score as a PDF, for printing or reading on a tablet. alphaTab's own print() opens a pop-up,
// which TaBello never allows; instead the score is laid out here for an A4 page, in black on white,
// in a block that only shows when printing (#score-print, see index.css), and the main process
// prints the page to PDF.

/** CSS pixels across an A4 page inside its margins (210 mm less 2 × 12 mm, at 96 px per inch). */
const PRINT_WIDTH = Math.floor(((210 - 2 * 12) / 25.4) * 96);
const PRINT_SCALE = 0.8;
const LAYOUT_TIMEOUT_MS = 60_000;

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/**
 * Lays the whole score out for paper and adds it to the page, hidden on screen. Returns a function
 * that removes it again.
 */
async function layOutForPrint(tex: string): Promise<() => void> {
  document.getElementById('score-print')?.remove();
  // alphaTab measures where it draws: off screen, at the page's width.
  const stage = document.createElement('div');
  stage.setAttribute('aria-hidden', 'true');
  stage.style.cssText = `position:fixed;top:0;left:${-4 * PRINT_WIDTH}px;width:${PRINT_WIDTH}px;opacity:0;pointer-events:none`;
  const host = document.createElement('div');
  stage.appendChild(host);
  document.body.appendChild(stage);
  const api = new AlphaTabApi(host, {
    // Everything at once: the view on screen draws only the part in sight.
    core: { logLevel: LogLevel.Warning, fontDirectory: './assets/font/', enableLazyLoading: false },
    notation: { elements: new Map([[NotationElement.EffectDynamics, false]]) },
    display: { layoutMode: LayoutMode.Page, scale: PRINT_SCALE },
    player: { enablePlayer: false },
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The score took too long to lay out.')), LAYOUT_TIMEOUT_MS);
      api.renderFinished.on(() => {
        clearTimeout(timer);
        resolve();
      });
      api.error.on((error) => {
        clearTimeout(timer);
        reject(error);
      });
      api.tex(tex);
    });
    await nextFrame();
    // One block per piece alphaTab drew (the title, then each line), top to bottom, so a page
    // break never cuts through a line of music.
    const pieces = [...host.querySelectorAll<HTMLElement>('.at-surface > div')]
      .filter((piece) => piece.querySelector('svg'))
      .sort((a, b) => (parseFloat(a.style.top) || 0) - (parseFloat(b.style.top) || 0));
    if (pieces.length === 0) throw new Error('The score could not be laid out for printing.');
    const print = document.createElement('div');
    print.id = 'score-print';
    // alphaTab's styles give its music font to glyphs inside a surface with these classes.
    print.className = 'at-surface at';
    for (const piece of pieces) {
      const block = document.createElement('div');
      block.className = 'score-print-part';
      piece.childNodes.forEach((node) => block.appendChild(node.cloneNode(true)));
      print.appendChild(block);
    }
    document.body.appendChild(print);
    return () => print.remove();
  } finally {
    api.destroy();
    stage.remove();
  }
}

/** The score (notation and tab as on screen, in black on white) as a PDF document. */
export async function scoreToPdf(tex: string): Promise<Uint8Array> {
  const remove = await layOutForPrint(tex);
  try {
    const result = await requireApi().printScorePdf();
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  } finally {
    remove();
  }
}
