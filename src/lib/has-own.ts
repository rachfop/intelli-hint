/** Whether `key` is the record's own property, not an inherited
 * `Object.prototype` name such as `constructor`. */
export const hasOwn = (record: Record<string, string>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);
