def solve(n):
    cols, diag, anti = set(), set(), set()
    board = []
    out = []

    def place(row):
        if row == n:
            out.append(list(board))
            return
        for c in range(n):
            if c in cols or (row - c) in diag or (row + c) in anti:
                continue
            cols.add(c); diag.add(row - c); anti.add(row + c)
            board.append(c)
            place(row + 1)
            board.pop()
            cols.discard(c); diag.discard(row - c); anti.discard(row + c)

    place(0)
    return out

# input:
# print(len(solve(5)))
