import { Component, createRef, type ReactNode } from "react";

interface Props {
  length: number;
  itemRenderer: (index: number) => ReactNode;
}

// ReactList walks every row to estimate scroll height. Use a bounded scrollbar and
// anchor the rendered rows by their measured height, including variable-height annotations.
export class WindowedList extends Component<Props> {
  private readonly container = createRef<HTMLDivElement>();
  private readonly content = createRef<HTMLDivElement>();
  private observer?: ResizeObserver;
  private previous = 0;
  private offset = 0;
  private first = 0;
  private count = 24;
  private anchor = 0;

  get items() { return this.content.current!; }
  private get viewport() { return this.container.current!.parentElement!; }
  private get extent() { return Math.min(16_000_000, this.props.length * 100); }
  private get maxScroll() { return Math.max(1, this.extent - this.viewport.clientHeight); }

  override componentDidMount() {
    this.viewport.addEventListener("scroll", this.scroll);
    this.observer = new ResizeObserver(this.resize);
    this.observer.observe(this.viewport);
    this.resize();
  }

  override componentWillUnmount() {
    this.observer?.disconnect();
    this.viewport.removeEventListener("scroll", this.scroll);
  }

  override componentDidUpdate(prev: Props) {
    if (prev.length !== this.props.length) this.jump(this.viewport.scrollTop);
    else this.position();
  }

  getVisibleRange() {
    const rect = this.viewport.getBoundingClientRect();
    const visible = Array.from(this.items.children).filter(child => {
      const bounds = child.getBoundingClientRect();
      return bounds.bottom > rect.top && bounds.top < rect.bottom;
    });
    return [Number(visible[0]?.getAttribute("data-row-number") ?? this.first),
      Number(visible.at(-1)?.getAttribute("data-row-number") ?? this.first)];
  }

  scrollTo(index: number) {
    this.viewport.scrollTop = this.maxScroll * Math.min(1, index / (this.props.length - 1));
    this.jump(this.viewport.scrollTop, index);
  }

  private resize = () => {
    this.count = Math.max(24, Math.ceil(this.viewport.clientHeight / 24) + 16);
    this.jump(this.viewport.scrollTop);
  };

  private jump(top: number, row = Math.round(top / this.maxScroll * (this.props.length - 1))) {
    this.previous = top;
    this.anchor = Math.max(0, Math.min(this.props.length - 1, row));
    this.first = Math.max(0, Math.min(this.anchor - 6, this.props.length - this.count));
    this.offset = 0;
    this.forceUpdate();
  }

  private position() {
    const child = this.items.children[this.anchor - this.first] as HTMLElement | undefined;
    const top = this.viewport.scrollTop;
    let y = top - (child?.offsetTop ?? 0) - this.offset;
    if (this.first + this.count >= this.props.length) {
      const bottom = top + this.viewport.clientHeight - this.items.offsetHeight;
      y = top >= this.maxScroll - 1 ? bottom : Math.max(y, bottom);
    }
    this.items.style.top = y + "px";
  }

  private scroll = () => {
    const top = this.viewport.scrollTop;
    if (top === this.previous) return;
    const delta = top - this.previous;
    if (top <= 0 || top >= this.maxScroll - 1 || Math.abs(delta) > this.viewport.clientHeight) {
      this.jump(top);
      return;
    }
    this.previous = top;
    const rect = this.viewport.getBoundingClientRect();
    const child = Array.from(this.items.children).find(item => item.getBoundingClientRect().bottom > rect.top);
    if (!child) return this.jump(top);
    this.anchor = Number(child.getAttribute("data-row-number"));
    this.offset = rect.top - child.getBoundingClientRect().top;
    const first = Math.max(0, Math.min(this.anchor - 6, this.props.length - this.count));
    if (first !== this.first) {
      // Native wheel movement is in physical pixels. Rebase the scrollbar to the
      // logical row so incremental scrolling cannot run out of space mid-document.
      const fraction = this.offset / Math.max(1, child.getBoundingClientRect().height);
      this.viewport.scrollTop = this.maxScroll * (this.anchor + fraction) / (this.props.length - 1);
      this.previous = this.viewport.scrollTop;
      this.first = first;
      this.forceUpdate();
    }
  };

  override render() {
    const rows = [];
    for (let i = this.first; i < Math.min(this.first + this.count, this.props.length); i++) {
      rows.push(this.props.itemRenderer(i));
    }
    return <div ref={this.container} style={{ height: this.extent, position: "relative", overflow: "clip", overflowAnchor: "none" }}>
      <div ref={this.content} style={{ position: "absolute", width: "100%" }}>{rows}</div>
    </div>;
  }
}
