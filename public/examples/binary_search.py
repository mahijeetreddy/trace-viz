# viz: nums as array
# viz: lo..hi as window(nums)
def binary_search(nums, target):
    lo, hi = 0, len(nums) - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        if nums[mid] == target:
            return mid
        if nums[mid] < target:
            lo = mid + 1
        else:
            hi = mid - 1
    return -1

# input:
# print(binary_search([1, 3, 4, 7, 9, 12, 15, 18, 21, 24], 15))
