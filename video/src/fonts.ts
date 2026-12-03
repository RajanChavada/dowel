import {loadFont as loadLocalFont} from '@remotion/fonts';
import {loadFont as loadInstrumentSerif} from '@remotion/google-fonts/InstrumentSerif';
import {loadFont as loadFigtree} from '@remotion/google-fonts/Figtree';
import {loadFont as loadPlexMono} from '@remotion/google-fonts/IBMPlexMono';
import {loadFont as loadJetBrainsMono} from '@remotion/google-fonts/JetBrainsMono';
import {staticFile} from 'remotion';

/**
 * Two working families and one mark:
 *   Figtree         every caption, headline, label and number. A plain geometric sans with open
 *                   shapes; set bold it stays readable at phone-feed size.
 *   JetBrains Mono  only inside the terminal.
 *   IBM Plex Mono   captions in the typewriter cuts. Its shapes come from IBM's typewriters,
 *                   and it is drawn cleanly enough to read at phone size.
 *   Instrument Serif  only the `dowel` wordmark.
 *
 * Fonts load through @remotion/google-fonts. On a machine with no route to Google Fonts
 * (CI, a sandbox), set REMOTION_FONTS=local to use the identical files in public/fonts.
 */
const useLocal = process.env.REMOTION_FONTS === 'local';

if (useLocal) {
  loadLocalFont({family: 'Instrument Serif', url: staticFile('fonts/InstrumentSerif-Regular.woff2'), weight: '400'});
  loadLocalFont({family: 'Figtree', url: staticFile('fonts/Figtree-500.woff2'), weight: '500'});
  loadLocalFont({family: 'Figtree', url: staticFile('fonts/Figtree-600.woff2'), weight: '600'});
  loadLocalFont({family: 'Figtree', url: staticFile('fonts/Figtree-700.woff2'), weight: '700'});
  loadLocalFont({family: 'IBM Plex Mono', url: staticFile('fonts/IBMPlexMono-600.woff2'), weight: '600'});
  loadLocalFont({family: 'JetBrains Mono', url: staticFile('fonts/JetBrainsMono-Regular.woff2'), weight: '400'});
  loadLocalFont({family: 'JetBrains Mono', url: staticFile('fonts/JetBrainsMono-Medium.woff2'), weight: '500'});
  loadLocalFont({family: 'JetBrains Mono', url: staticFile('fonts/JetBrainsMono-Bold.woff2'), weight: '700'});
} else {
  loadInstrumentSerif('normal', {weights: ['400'], subsets: ['latin']});
  loadFigtree('normal', {weights: ['500', '600', '700'], subsets: ['latin']});
  loadPlexMono('normal', {weights: ['600'], subsets: ['latin']});
  loadJetBrainsMono('normal', {weights: ['400', '500', '700'], subsets: ['latin']});
}

export const SERIF = '"Instrument Serif", Georgia, serif';
export const SANS = 'Figtree, "Helvetica Neue", Arial, sans-serif';
export const MONO = '"JetBrains Mono", "SF Mono", Menlo, monospace';
export const TYPEWRITER = '"IBM Plex Mono", "Courier New", monospace';
