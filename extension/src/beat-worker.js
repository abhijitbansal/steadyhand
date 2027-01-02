// beat-worker.js: the clock of an Apply run (panel-app.js startBeat). Chrome slows the timers of a covered side panel to one a minute, and the
// manager lets Claude act only on a report of the last seconds; the timers of a worker keep their pace. It says nothing
// but "now", and it ends with the run.
onmessage = ({ data }) => {
  setInterval(() => postMessage(0), data);
};
