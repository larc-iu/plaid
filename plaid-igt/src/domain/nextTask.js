// The next task, through a message rather than a timer: a tab in the
// background runs a chain of zero timers once a second, which made a long
// recording's envelope take most of a minute there. Work on a long recording
// awaits it between slices, so the page answers in between.
export const nextTask = () =>
  new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
