// Test pilot: answers with the observation and how many steps it has been given, so a step run twice or an
// answer taken late shows.
export default () => ({
  name: 'counter',
  steps: 0,
  reset() {
    this.steps = 0;
  },
  act(obs: Float32Array) {
    return new Float32Array([obs[0]!, ++this.steps, 0, 0]);
  },
});
