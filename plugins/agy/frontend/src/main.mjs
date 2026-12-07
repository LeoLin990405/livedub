import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import { createController } from './app-controller.mjs';
import { mountAppView } from './views.mjs';

const toggleAuxPaneResultSchema = z.object({ isError: z.boolean().optional() }).passthrough();
const rootEl = document.getElementById('app');

const app = new App({ name: 'LiveDub', version: '0.7.0' }, {});

let view = null;

const controller = createController({
  app,
  applyDocumentTheme,
  applyHostStyleVariables,
  toggleAuxPaneResultSchema,
  onStateChange: (nextState) => {
    if (view) view.render(nextState);
  },
});

view = mountAppView(rootEl, controller);
view.render(controller.getState());

void controller.init();
