import { App, Plugin, PluginSettingTab, Setting, MarkdownRenderChild, TFile, Modal, TextAreaComponent, Editor } from 'obsidian';

interface ChatMessage {
    id: string;
    role: 'A' | 'B';
    content: string;
}

interface ChatPluginSettings {
    userName: string;
    botName: string;
}

const DEFAULT_SETTINGS: ChatPluginSettings = {
    userName: '发送',
    botName: '对方'
}

export default class CodeBlockChatPlugin extends Plugin {
    settings: ChatPluginSettings;

    async onload() {
        await this.loadSettings();
        this.addSettingTab(new ChatSettingTab(this.app, this));

        this.addCommand({
            id: 'insert-chat-block',
            name: '插入聊天室代码块',
            editorCallback: (editor: Editor) => {
                editor.replaceSelection("\n```chat\n[]\n```\n");
            }
        });

        this.registerMarkdownCodeBlockProcessor("chat", async (source, el, ctx) => {
            const child = new CodeBlockChatChild(el, this.app, ctx, this.settings, source);
            ctx.addChild(child);
        });
    }

    async loadSettings() { this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData()); }
    async saveSettings() { await this.saveData(this.settings); }
}

/** --- 编辑模态框 --- **/
type ChatAction = 'save' | 'delete' | 'insertA' | 'insertB';
class EditModal extends Modal {
    result: string;
    onSubmit: (action: ChatAction, text: string) => void;
    constructor(app: App, cur: string, sub: (action: ChatAction, text: string) => void) { super(app); this.result = cur; this.onSubmit = sub; }
    onOpen() {
        const { contentEl } = this;
        contentEl.createEl("h2", { text: "编辑消息" });
        const tc = new TextAreaComponent(contentEl).setValue(this.result).onChange(v => this.result = v);
        tc.inputEl.addClass("chat-modal-textarea");
        const actionArea = contentEl.createDiv({ cls: "chat-modal-action-area" });
        const insertBtns = actionArea.createDiv({ cls: "chat-modal-row" });
        insertBtns.createEl("button", { text: "+ 我", cls: "chat-mini-btn btn-u" }).onclick = () => { this.close(); this.onSubmit('insertA', this.result); };
        insertBtns.createEl("button", { text: "+ 对方", cls: "chat-mini-btn btn-b" }).onclick = () => { this.close(); this.onSubmit('insertB', this.result); };
        const footerRow = contentEl.createDiv({ cls: "chat-modal-btn-row" });
        footerRow.createEl("button", { text: "删除单条", cls: "mod-warning" }).onclick = () => { this.close(); this.onSubmit('delete', ""); };
        footerRow.createEl("button", { text: "保存", cls: "mod-cta" }).onclick = () => { this.close(); this.onSubmit('save', this.result); };
    }
}

/** --- 渲染组件 --- **/
class CodeBlockChatChild extends MarkdownRenderChild {
    app: App;
    ctx: any;
    settings: ChatPluginSettings;
    messages: ChatMessage[] = [];
    selectedIds: Set<string> = new Set();

    // --- incremental UI state ---
    chatWrap: HTMLElement;
    toolbarEl: HTMLElement | null = null;
    listEl: HTMLElement;
    messageRows: Map<string, { row: HTMLElement; checkbox: HTMLInputElement; bubble: HTMLElement }> = new Map();

    constructor(containerEl: HTMLElement, app: App, ctx: any, settings: ChatPluginSettings, source: string) {
        super(containerEl);
        this.app = app; this.ctx = ctx; this.settings = settings;
        try { 
            const parsed = JSON.parse(source || "[]");
            this.messages = parsed.map((m: any) => ({ id: m.id || Math.random().toString(36).substr(2, 9), role: m.role, content: m.content }));
        } catch (e) { this.messages = []; }
    }

    async onload() { this.renderUI(); }
    generateId() { return Math.random().toString(36).substr(2, 9); }

    async updateCodeBlock() {
        const section = this.ctx.getSectionInfo(this.containerEl);
        if (!section) return;
        const file = this.app.vault.getAbstractFileByPath(this.ctx.sourcePath);
        if (!(file instanceof TFile)) return;
        await this.app.vault.process(file, (data) => {
            const lines = data.split('\n');
            const newLines = [...lines.slice(0, section.lineStart + 1), JSON.stringify(this.messages), ...lines.slice(section.lineEnd)];
            return newLines.join('\n');
        });
    }

    renderUI() {
        // clear selections and previous toolbar when rebuilding entire container
        this.selectedIds.clear();
        this.containerEl.empty();
        this.toolbarEl = null; // clear any old toolbar reference
        const chatWrap = this.containerEl.createDiv({ cls: "chat-p-container" });
        this.chatWrap = chatWrap;
        
        // 1. 顶部悬浮管理条（仅在有选中时出现）
        if (this.selectedIds.size > 0) {
            const toolbar = chatWrap.createDiv({ cls: "chat-selection-toolbar" });
            toolbar.createEl("span", { text: `已选 ${this.selectedIds.size} 条` });
            const btnGroup = toolbar.createDiv({ cls: "chat-selection-btns" });
            btnGroup.createEl("button", { text: "清除选中", cls: "chat-mini-btn" }).onclick = () => {
                this.selectedIds.clear(); this.renderUI();
            };
            btnGroup.createEl("button", { text: "批量删除", cls: "chat-mini-btn mod-error" }).onclick = async () => {
                this.messages = this.messages.filter(m => !this.selectedIds.has(m.id));
                this.selectedIds.clear();
                await this.updateCodeBlock();
                this.renderUI();
            };
        }

        const listEl = chatWrap.createDiv({ cls: "chat-p-list" });

        this.messages.forEach((msg) => {
            const isUser = msg.role === 'A';
            const itemRow = listEl.createDiv({ cls: `chat-item-row ${isUser ? 'row-user' : 'row-bot'}` });
            
            // 选择框（始终存在但默认半透明，点击气泡也可触发）
            const cb = itemRow.createEl("input", { type: "checkbox", cls: "chat-selector" });
            cb.checked = this.selectedIds.has(msg.id);
            cb.onclick = (e) => {
                e.stopPropagation();
                // update selection state and toolbar without full rerender
                const checked = cb.checked;
                if (checked) this.selectedIds.add(msg.id);
                else this.selectedIds.delete(msg.id);
                itemRow.classList.toggle('selected', checked);
                this.updateSelectionToolbar();
            };

            const bubble = itemRow.createDiv({ cls: `chat-p-bubble ${isUser ? 'chat-user' : 'chat-bot'}` });
            bubble.textContent = msg.content;
            
            // 点击逻辑：如果有选中项，则继续选择；否则打开编辑
            bubble.onclick = (e) => {
                if (this.selectedIds.size > 0 || e.shiftKey) {
                    const currently = this.selectedIds.has(msg.id);
                    const newState = !currently;
                    if (newState) this.selectedIds.add(msg.id);
                    else this.selectedIds.delete(msg.id);
                    itemRow.classList.toggle('selected', newState);
                    cb.checked = newState;
                    this.updateSelectionToolbar();
                } else {
                    new EditModal(this.app, msg.content, async (action, text) => {
						
                        const idx = this.messages.findIndex(m => m.id === msg.id);
                        if (action === 'save' && this.messages[idx]) this.messages[idx].content = text.trim() || " ";
                        else if (action === 'delete') this.messages.splice(idx, 1);
                        else if (action === 'insertA' || action === 'insertB') 
                            this.messages.splice(idx, 0, { id: this.generateId(), role: action === 'insertA' ? 'A' : 'B', content: text.trim() });
                        await this.updateCodeBlock();
                        this.renderUI();
                    }).open();
                }
            };
        });

        // 2. 底部输入栏：左右分离布局
        const footer = chatWrap.createDiv({ cls: "chat-p-footer-split" });
        
        // 左侧按钮
        const btnB = footer.createEl("button", { text: this.settings.botName, cls: "chat-btn-style btn-b" });
        
        // 中间输入框
        const input = footer.createEl("textarea", { cls: "chat-p-input", placeholder: "键入消息..." });
        
        // 右侧按钮
        const btnA = footer.createEl("button", { text: this.settings.userName, cls: "chat-btn-style btn-u" });

        const send = async (role: 'A' | 'B') => {
            const val = input.value.trim(); if (!val) return;
            this.messages.push({ id: this.generateId(), role, content: val });
            await this.updateCodeBlock();
            input.value = ""; this.renderUI();
        };

        btnB.onclick = () => send('B');
        btnA.onclick = () => send('A');
        input.oninput = () => { input.style.height = "auto"; input.style.height = input.scrollHeight + "px"; };
        input.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send('A'); }};
    }

    // update or create selection toolbar based on selectedIds
    updateSelectionToolbar() {
        if (this.selectedIds.size > 0) {
            if (!this.toolbarEl) {
                const chatWrap = this.chatWrap || this.containerEl.querySelector('.chat-p-container') as HTMLElement;
                this.toolbarEl = chatWrap.createDiv({ cls: 'chat-selection-toolbar' });
                chatWrap.prepend(this.toolbarEl)
                this.toolbarEl.createEl('span', { text: '' });
                const btnGroup = this.toolbarEl.createDiv({ cls: 'chat-selection-btns' });
                btnGroup.createEl('button', { text: '清除选中', cls: 'chat-mini-btn' }).onclick = () => {
                    this.selectedIds.clear();
                    this.containerEl.querySelectorAll('.chat-item-row').forEach(r => r.classList.remove('selected'));
                    this.containerEl.querySelectorAll('.chat-selector').forEach((cb: any) => cb.checked = false);
                    this.updateSelectionToolbar();
                };
                btnGroup.createEl('button', { text: '批量删除', cls: 'chat-mini-btn mod-error' }).onclick = async () => {
                    this.messages = this.messages.filter(m => !this.selectedIds.has(m.id));
                    this.selectedIds.clear();
                    await this.updateCodeBlock();
                    this.renderUI();
                };
            }
            const span = this.toolbarEl.querySelector('span');
            if (span) span.textContent = `已选 ${this.selectedIds.size} 条`;
        } else if (this.toolbarEl) {
            this.toolbarEl.remove();
            this.toolbarEl = null;
        }
    }
}

class ChatSettingTab extends PluginSettingTab {
    plugin: CodeBlockChatPlugin;
    constructor(app: App, plugin: CodeBlockChatPlugin) { super(app, plugin); this.plugin = plugin; }
    display() {
        const { containerEl } = this; containerEl.empty();
        new Setting(containerEl).setName("发送按钮").addText(t => t.setValue(this.plugin.settings.userName).onChange(async v => { this.plugin.settings.userName = v; await this.plugin.saveSettings(); }));
        new Setting(containerEl).setName("对方按钮").addText(t => t.setValue(this.plugin.settings.botName).onChange(async v => { this.plugin.settings.botName = v; await this.plugin.saveSettings(); }));
    }
}
