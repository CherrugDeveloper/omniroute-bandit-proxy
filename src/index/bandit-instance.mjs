// Bandit Instance Holder
// The bandit singleton is created in the entry point (src/index.mjs).
// Modules under src/index/ need access to it without importing the entry
// (which would create a circular dependency).

let bandit = null;

export function setBanditInstance(b) {
  bandit = b;
}

export function getBandit() {
  return bandit;
}
