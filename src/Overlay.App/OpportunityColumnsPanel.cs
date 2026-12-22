using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace Overlay.App;

// Fill down beside the message pane, then continue in a new column to its left.
// Beyond the monitor's width budget, retain every item in the scrollable last column.
public sealed class OpportunityColumnsPanel : Panel
{
    internal const double CardWidth=320;
    private readonly List<Rect> positions=[];
    private int columns=1;
    private readonly List<double> heights=[];
    private readonly List<TranslateTransform> compensation=[];
    private double scrollOffset,viewportHeight;
    protected override Size MeasureOverride(Size available)
    {
        DependencyObject? ancestor=VisualTreeHelper.GetParent(this);
        while(ancestor is not null && ancestor is not OpportunityBoard)ancestor=VisualTreeHelper.GetParent(ancestor);
        var board=ancestor as OpportunityBoard;
        var height=Math.Max(1,board?.CardViewportHeight??600);
        var maxColumns=board?.MaximumColumns??1;
        positions.Clear();heights.Clear();
        double y=0,maxHeight=0,totalHeight=0;var column=0;
        foreach(UIElement child in InternalChildren)
        {
            child.Measure(new Size(CardWidth,double.PositiveInfinity));
            var itemHeight=Math.Ceiling(child.DesiredSize.Height);
            totalHeight+=itemHeight;
            if(y>0 && y+itemHeight>height && column+1<maxColumns)
            {
                heights.Add(y);
                column++;
                y=0;
            }
            positions.Add(new Rect(column*CardWidth,y,CardWidth,itemHeight));
            y+=itemHeight;maxHeight=Math.Max(maxHeight,y);
        }
        heights.Add(y);
        columns=heights.Count;
        while(compensation.Count<columns)compensation.Add(new TranslateTransform());
        board?.ReportSingleColumnHeight(totalHeight);board?.ReportColumns(columns);
        return new Size(columns*CardWidth,maxHeight);
    }
    // The outer ScrollViewer drives all columns. Stop each at its own bottom
    // instead of scrolling a shorter column off screen. A tall individual card
    // still gets its full travel. Shared transforms avoid layout on wheel input.
    internal void ScrollColumns(double offset,double height)
    {
        scrollOffset=offset;
        viewportHeight=height;
        for(var i=0;i<heights.Count;i++)
        {
            var extra=Math.Max(0,offset-Math.Max(0,heights[i]-height));
            if(compensation[i].Y!=extra)compensation[i].Y=extra;
        }
    }
    // Rows have already been measured. Only translate containers intersecting
    // the old viewport instead of walking every visual on each age or quote tick.
    internal IEnumerable<int> VisibleIndices(double top,double height)
    {
        for(var i=0;i<positions.Count;i++)
        {
            var p=positions[i];
            if(compensation[(int)(p.X/CardWidth)].Y<=.01 && p.Bottom>top && p.Top<top+height)yield return i;
        }
    }
    protected override Size ArrangeOverride(Size finalSize)
    {
        ScrollColumns(scrollOffset,viewportHeight);
        for(var i=0;i<InternalChildren.Count;i++)
        {
            var p=positions[i];
            var shift=columns==1?Transform.Identity:compensation[(int)(p.X/CardWidth)];
            if(InternalChildren[i].RenderTransform!=shift)InternalChildren[i].RenderTransform=shift;
            p.X=(columns-1)*CardWidth-p.X;
            InternalChildren[i].Arrange(p);
        }
        return finalSize;
    }
}
