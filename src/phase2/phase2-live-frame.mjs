import { hasGamesofaDesktopTileTemplates, matchGamesofaDesktopDigit, matchGamesofaDesktopTile,
  recognizeFrame } from '../phase1/vision.mjs';
import { recognizeGamesofaDesktop } from '../phase1/gamesofa-desktop-state.mjs';
import { recognizeMajiangTaiwanFrame } from '../phase1/majiang-taiwan-state.mjs';
import { recognizeTwmjFrame } from '../phase1/twmj-state.mjs';

export function recognizePhaseTwoFrame({ width, height, data }) {
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1 ||
      !(data instanceof Uint8Array || data instanceof Uint8ClampedArray)) {
    throw new TypeError('Provide positive image dimensions and packed byte pixels.');
  }
  const pixels = width * height;
  let rgb = data;
  if (data.length === pixels * 4) {
    rgb = new Uint8Array(pixels * 3);
    for (let index = 0, input = 0; index < rgb.length; index += 3, input += 4) {
      rgb[index] = data[input];
      rgb[index + 1] = data[input + 1];
      rgb[index + 2] = data[input + 2];
    }
  } else if (data.length !== pixels * 3) {
    throw new TypeError('Image pixels must be packed RGB24 or RGBA32.');
  }
  const input = { width, height, rgb, includeHandSlots: true };
  const labBoard = recognizeMajiangTaiwanFrame(input);
  if (labBoard) return labBoard;
  const recordedLayout = recognizeFrame(input);
  if (recordedLayout.state.observation !== 'unknown') return recordedLayout;
  return recognizeGamesofaDesktop(input, { matchTile: matchGamesofaDesktopTile, matchDigit: matchGamesofaDesktopDigit,
    calibrated: hasGamesofaDesktopTileTemplates() }) ?? recognizeTwmjFrame(input) ?? recordedLayout;
}
