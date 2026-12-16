// Location of the speech model
const path = require('path');

const { MODELS_DIR } = require('../paths');
const STT_MODEL_NAME = 'sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25';
const STT_MODEL_DIR = path.join(MODELS_DIR, STT_MODEL_NAME);
const STT_FILES = ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'];

module.exports = { MODELS_DIR, STT_MODEL_NAME, STT_MODEL_DIR, STT_FILES };
