// Browsers slow down timers in a hidden tab. A worker's timer keeps its pace.
setInterval(() => postMessage(0), 250);
