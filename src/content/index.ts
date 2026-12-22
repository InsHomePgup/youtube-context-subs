import { ContentController } from './controller';

declare global {
  interface Window {
    __ytcsController?: ContentController;
  }
}

if (!window.__ytcsController) {
  const controller = new ContentController();
  window.__ytcsController = controller;
  void controller.init();
}
