const pattern = /^(?:0|[1-9]\d{0,34})\.\d{2,324}$/;

export function isReferenceISK(value: string) {
  return value.length <= 360 && pattern.test(value) && (value.indexOf('.') === value.length - 3 || !value.endsWith('0'));
}

export function compareReferenceISK(left: string, right: string) {
  if (!isReferenceISK(left) || !isReferenceISK(right)) throw new RangeError('Invalid reference amount.');
  // Both amounts are nonnegative and have no leading zeroes. With equal
  // integer widths, a longer matching prefix can only add positive value
  // because extra fractional digits never end in zero.
  const a = left.indexOf('.'), b = right.indexOf('.');
  if (a !== b) return a < b ? -1 : 1;
  return left < right ? -1 : left > right ? 1 : 0;
}
