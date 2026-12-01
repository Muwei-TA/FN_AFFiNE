import { VirtualKeyboardProvider } from '@blocksuite/affine-shared/services';
import { Container } from '@blocksuite/global/di';
import { signal } from '@preact/signals-core';
import { nothing } from 'lit';
import { expect, test } from 'vitest';

import { AffineKeyboardToolbarWidget } from '../../../widgets/keyboard-toolbar/src/widget.js';
import { AffineMobileLinkedDocMenu } from '../../../widgets/linked-doc/src/mobile-linked-doc-menu.js';

test('mobile web editors can resolve keyboard controls without a keyboard service', () => {
  const provider = new Container().provider();
  const std = {
    get: provider.get.bind(provider),
    getOptional: provider.getOptional.bind(provider),
    view: { setWidget() {}, deleteWidget() {} },
    host: document.createElement('div'),
    event: { active$: signal(true) },
  };
  customElements.define(
    'test-keyboard-toolbar-widget',
    AffineKeyboardToolbarWidget
  );
  const widget = new AffineKeyboardToolbarWidget();
  Object.defineProperties(widget, {
    std: { value: std },
    block: { value: { rootComponent: document.createElement('div') } },
    store: { value: { readonly: false, get: () => ({ getFlag: () => true }) } },
  });
  widget.connectedCallback();
  expect(widget.render()).toBe(nothing);
  widget.disconnectedCallback();
  const menu = Object.create(AffineMobileLinkedDocMenu.prototype, {
    context: { value: { std } },
  }) as AffineMobileLinkedDocMenu;
  expect(menu.keyboard).toBeUndefined();
});

test('mobile editors retain registered keyboard actions', () => {
  const keyboard = {
    visible$: signal(true),
    height$: signal(300),
    staticHeight$: signal(300),
    appTabSafeArea$: signal('0px'),
    show() {},
    hide() {},
  };
  const container = new Container();
  container.addImpl(VirtualKeyboardProvider, keyboard);
  const widget = Object.create(AffineKeyboardToolbarWidget.prototype, {
    std: { value: container.provider() },
  }) as AffineKeyboardToolbarWidget;
  expect(widget.keyboard).toBe(keyboard);
});
