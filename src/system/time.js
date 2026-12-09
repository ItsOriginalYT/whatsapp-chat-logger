'use strict';
function dayMYT(value = Date.now()) {
  return new Date(new Date(value).getTime() + 8 * 3600000).toISOString().slice(0, 10);
}
module.exports = { dayMYT };
